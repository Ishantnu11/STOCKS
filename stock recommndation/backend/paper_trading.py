"""
Paper-Trading Ledger — SQLite SQL Storage (`paper_positions` & `paper_trades`)
Adapted from indiandaytrader/Bhanu-Indian-Day-Trader (bhanu/paper.py).
Paper execution only; no real orders are ever placed.

Rules preserved:
  - Long requires stop < entry < target; Short requires target < entry < stop
  - Stop is immutable once open
  - Daily risk_taken_today sums FULL max_loss of every entry placed that day
  - Flat by 15:15 IST (`flat_all`) closes every open position at live market prices
"""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Mapping, Optional

try:
    from zoneinfo import ZoneInfo
except ImportError:
    ZoneInfo = None  # type: ignore[assignment]

import auth_service as auth_mod
import database as db

IST = ZoneInfo("Asia/Kolkata") if ZoneInfo is not None else timezone(timedelta(hours=5, minutes=30))
FLAT_REASON = "15:15 flat"
DEFAULT_USER_ID = "U-0001"


def _now_iso() -> str:
    return datetime.now(IST).isoformat(timespec="seconds")


def _day_of(iso_ts: str) -> str:
    return datetime.fromisoformat(iso_ts).astimezone(IST).date().isoformat()


def _validate_setup(direction: str, qty: float, entry: float, stop: float, target: float) -> None:
    if direction not in ("long", "short"):
        raise ValueError(f"Direction must be 'long' or 'short', got {direction!r}")
    if qty <= 0:
        raise ValueError("Quantity must be positive")
    for name, value in (("entry", entry), ("stop", stop), ("target", target)):
        if value <= 0:
            raise ValueError(f"{name} must be a positive price, got {value!r}")
    if direction == "long" and not stop < entry < target:
        raise ValueError("For a Long trade: Stop < Entry < Target is required")
    if direction == "short" and not target < entry < stop:
        raise ValueError("For a Short trade: Target < Entry < Stop is required")


def _max_loss(qty: float, entry: float, stop: float) -> float:
    return round(float(qty) * abs(float(entry) - float(stop)), 2)


def _realised_pnl(direction: str, qty: float, entry: float, exit_price: float) -> float:
    if direction == "long":
        return round(float(qty) * (float(exit_price) - float(entry)), 2)
    return round(float(qty) * (float(entry) - float(exit_price)), 2)


def _row_to_pos(row) -> Dict[str, Any]:
    return {
        "id": row["id"],
        "user_id": row["user_id"],
        "symbol": row["symbol"],
        "direction": row["direction"],
        "qty": float(row["qty"]),
        "entry": float(row["entry"]),
        "stop": float(row["stop"]),
        "target": float(row["target"]),
        "rr": float(row["rr"]),
        "note": row["note"] or "",
        "status": row["status"],
        "opened_at": row["opened_at"],
        "max_loss": float(row["max_loss"]),
    }


def _row_to_trade(row) -> Dict[str, Any]:
    return {
        **_row_to_pos(row),
        "exit_price": float(row["exit_price"]),
        "exit_reason": row["exit_reason"],
        "closed_at": row["closed_at"],
        "realised_pnl": float(row["realised_pnl"]),
        "r_multiple": float(row["r_multiple"]),
    }


def _ensure_uid(user: Optional[Dict[str, Any]]) -> str:
    if user and user.get("id"):
        auth_mod.ensure_user_exists(user)
        return user["id"]
    return DEFAULT_USER_ID


def load_state(user: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    uid = _ensure_uid(user)
    with db.get_conn() as conn:
        pos_rows = conn.execute(
            "SELECT * FROM paper_positions WHERE user_id = ? ORDER BY opened_at ASC",
            (uid,),
        ).fetchall()
        trd_rows = conn.execute(
            "SELECT * FROM paper_trades WHERE user_id = ? ORDER BY closed_at ASC",
            (uid,),
        ).fetchall()
    return {
        "positions": [_row_to_pos(r) for r in pos_rows],
        "trades": [_row_to_trade(r) for r in trd_rows],
    }


def _next_paper_id(conn) -> str:
    row = conn.execute("SELECT meta_value FROM app_meta WHERE meta_key = 'paper_seq'").fetchone()
    seq = (int(row["meta_value"]) if row else 0) + 1
    pid = f"P-{seq:04d}"
    while (
        conn.execute("SELECT 1 FROM paper_positions WHERE id = ?", (pid,)).fetchone()
        or conn.execute("SELECT 1 FROM paper_trades WHERE id = ?", (pid,)).fetchone()
    ):
        seq += 1
        pid = f"P-{seq:04d}"
    db.upsert_meta(conn, "paper_seq", str(seq))
    return pid


def open_position(
    symbol: str,
    direction: str,
    qty: float,
    entry: float,
    stop: float,
    target: float,
    note: str = "",
    user: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    _validate_setup(direction, qty, entry, stop, target)
    uid = _ensure_uid(user)
    max_loss_val = _max_loss(qty, entry, stop)
    risk_unit = abs(float(entry) - float(stop))
    reward_unit = abs(float(target) - float(entry))
    rr = round(reward_unit / risk_unit, 2) if risk_unit > 0 else 0.0
    opened_at = _now_iso()
    sym = str(symbol).strip().upper()
    clean_note = (note or "").strip()

    with db.get_conn() as conn:
        pid = _next_paper_id(conn)
        conn.execute(
            """
            INSERT INTO paper_positions
            (id, user_id, symbol, direction, qty, entry, stop, target, rr, note, status, opened_at, max_loss)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)
            """,
            (pid, uid, sym, direction, float(qty), round(float(entry), 2), round(float(stop), 2), round(float(target), 2), rr, clean_note, opened_at, max_loss_val),
        )
        row = conn.execute("SELECT * FROM paper_positions WHERE id = ?", (pid,)).fetchone()
        return _row_to_pos(row)


def close_position(
    pos_id: str,
    exit_price: float,
    reason: str = "Manual square-off",
    user: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    if exit_price <= 0:
        raise ValueError(f"exit_price must be positive, got {exit_price!r}")
    uid = _ensure_uid(user)

    with db.get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM paper_positions WHERE id = ? AND user_id = ? AND status = 'open'",
            (pos_id, uid),
        ).fetchone()
        if row is None:
            raise KeyError(f"No open position with id {pos_id!r}")

        pos = _row_to_pos(row)
        pnl = _realised_pnl(pos["direction"], pos["qty"], pos["entry"], exit_price)
        max_loss_val = float(pos["max_loss"] or _max_loss(pos["qty"], pos["entry"], pos["stop"]))
        r_mult = round((pnl / max_loss_val), 2) if max_loss_val > 0 else 0.0
        closed_at = _now_iso()
        clean_reason = reason or "Manual square-off"
        exit_px = round(float(exit_price), 2)

        conn.execute("DELETE FROM paper_positions WHERE id = ? AND user_id = ?", (pos_id, uid))
        conn.execute(
            """
            INSERT INTO paper_trades
            (id, user_id, symbol, direction, qty, entry, stop, target, rr, note, status, opened_at, max_loss, exit_price, exit_reason, closed_at, realised_pnl, r_multiple)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'closed', ?, ?, ?, ?, ?, ?, ?)
            """,
            (pos["id"], uid, pos["symbol"], pos["direction"], pos["qty"], pos["entry"], pos["stop"], pos["target"], pos["rr"], pos["note"], pos["opened_at"], max_loss_val, exit_px, clean_reason, closed_at, pnl, r_mult),
        )
        tr_row = conn.execute("SELECT * FROM paper_trades WHERE id = ?", (pos_id,)).fetchone()
        return _row_to_trade(tr_row)


def day_summary(day: Optional[date] = None, user: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    day_str = (day or datetime.now(IST).date()).isoformat()
    state = load_state(user)
    trades_today = [t for t in state["trades"] if _day_of(t["closed_at"]) == day_str]
    entries_today = [
        p for p in state["positions"] if _day_of(p["opened_at"]) == day_str
    ] + [
        t for t in state["trades"] if _day_of(t["opened_at"]) == day_str
    ]
    all_trades = state["trades"]
    wins = sum(1 for t in all_trades if float(t.get("realised_pnl", 0)) > 0)
    total_realised = round(sum(float(t.get("realised_pnl", 0)) for t in all_trades), 2)

    now_ist = datetime.now(IST)
    flat_reminder = bool(state["positions"]) and ((now_ist.hour == 15 and now_ist.minute >= 10) or now_ist.hour > 15)

    return {
        "date": day_str,
        "ist_time": now_ist.strftime("%H:%M:%S IST"),
        "trades_today": len(trades_today),
        "realised_pnl_today": round(sum(float(t.get("realised_pnl", 0)) for t in trades_today), 2),
        "total_realised_pnl": total_realised,
        "total_trades": len(all_trades),
        "win_rate": round((wins / len(all_trades)) * 100.0, 1) if all_trades else 0.0,
        "risk_taken_today": round(sum(float(p.get("max_loss", 0)) for p in entries_today), 2),
        "open_positions": len(state["positions"]),
        "flat": len(state["positions"]) == 0,
        "flat_reminder": flat_reminder,
    }


def flat_all(
    prices: Mapping[str, float],
    reason: str = FLAT_REASON,
    user: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    state = load_state(user)
    closed: List[Dict[str, Any]] = []
    unclosed: List[str] = []
    for position in list(state["positions"]):
        sym = position["symbol"]
        price = prices.get(sym)
        if price is None or price <= 0:
            unclosed.append(position["id"])
            continue
        closed.append(close_position(position["id"], float(price), reason, user=user))
    return {"closed": closed, "unclosed": unclosed}


def reset_ledger(user: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    uid = _ensure_uid(user)
    with db.get_conn() as conn:
        conn.execute("DELETE FROM paper_positions WHERE user_id = ?", (uid,))
        conn.execute("DELETE FROM paper_trades WHERE user_id = ?", (uid,))
    return {"positions": [], "trades": []}

"""
Backtesting & Monte Carlo Time Machine Engine
Adapted directly from indiandaytrader/Bhanu-Indian-Day-Trader:
  - bhanu/timemachine.py (10,000-replay Monte Carlo + History Replay)
  - bhanu/timecheck.py   (Verdict vs break-even 1/(1+R), Net R after brokerage & slippage, Scenario grid)
  - bhanu/range_replay.py & scripts/backtest_orb_nifty.py (ORB 15m, ORB 30m, Rolling Channel historical backtest)

Runs on genuine 60-day 5-minute NSE intraday bars fetched via Yahoo Finance v8.
"""
from __future__ import annotations

import datetime
import logging
import math
import random
import threading
import time
from collections import defaultdict
from typing import Any, Dict, List, Optional, Sequence, Tuple

import requests
from requests.adapters import HTTPAdapter

logger = logging.getLogger(__name__)

IST = datetime.timezone(datetime.timedelta(hours=5, minutes=30))

BARS_PER_SESSION = 75
MIN_BARS_FULL_SESSION = 65
FLAT_BY_INDEX = 71  # 15:15 IST bar on a 09:15-15:30 5m grid
FIRST_TRADE_INDEX = 3  # after 09:15-09:30 ORB
MIN_SESSIONS = 15
POOL_DAYS = 60
DEFAULT_N = 10_000
DEFAULT_SEED = 19

DEFAULT_BROKERAGE = 20.0
DEFAULT_SLIPPAGE_BPS = 5.0
BROKERAGE_SCENARIOS = [0.0, 20.0, 40.0]
SLIPPAGE_SCENARIOS = [0.0, 5.0, 10.0]

MC_LIMITATIONS = [
    "Resampled 5-minute bars break autocorrelation, volatility clustering, and intraday trend persistence.",
    "Assumes upcoming sessions behave similarly to the last 60 days of NSE 5-minute sessions (regime shifts are not modelled).",
    "On bars touching both stop and target, Stop is checked first; gap-through stops are scored as -1.0R even though real fills can slip further.",
    "Gross figures exclude brokerage, STT, stamp duty, GST, and bid-ask slippage — inspect Net R and the Charges & Slippage grid.",
    "For options trades, spot/underlying bar replays ignore theta decay and IV crush.",
    "Statistical reality check only, not proof of an edge — never trade on Monte Carlo probabilities alone.",
]

_ALIASES = {
    "NIFTY": "^NSEI",
    "NIFTY 50": "^NSEI",
    "NIFTY50": "^NSEI",
    "NSEI": "^NSEI",
    "BANKNIFTY": "^NSEBANK",
    "BANK NIFTY": "^NSEBANK",
    "NIFTY BANK": "^NSEBANK",
    "NSEBANK": "^NSEBANK",
    "SENSEX": "^BSESN",
    "BSESN": "^BSESN",
    "TATAMOTORS": "TMPV",
    "ZOMATO": "ETERNAL",
    "HDFC": "HDFCBANK",
}

STRATEGIES = {
    "orb15": "15-minute ORB (09:15–09:30)",
    "orb30": "30-minute ORB (09:15–09:45)",
    "channel": "Rolling 6-bar Breakout",
}

_http_local = threading.local()
_bars_cache: Dict[str, Tuple[float, List[Dict[str, Any]]]] = {}
_BARS_CACHE_TTL = 300.0  # 5 min cache for 60-day historical bars


def _get_session() -> requests.Session:
    s = getattr(_http_local, "session", None)
    if s is None:
        s = requests.Session()
        adapter = HTTPAdapter(pool_connections=8, pool_maxsize=8)
        s.mount("https://", adapter)
        s.headers.update({
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            "Accept": "application/json",
        })
        _http_local.session = s
    return s


def _resolve_yahoo_symbol(symbol: str) -> str:
    raw = symbol.strip().upper()
    if raw in _ALIASES:
        mapped = _ALIASES[raw]
        return mapped if mapped.startswith("^") else f"{mapped}.NS"
    if raw.startswith("^") or raw.endswith(".NS") or raw.endswith(".BO"):
        return raw
    return f"{raw}.NS"


def fetch_bars_5m_60d(symbol: str) -> List[Dict[str, Any]]:
    """Fetch 60 days of 5-minute OHLCV bars from Yahoo Finance v8."""
    yf_sym = _resolve_yahoo_symbol(symbol)
    now = time.time()
    cached = _bars_cache.get(yf_sym)
    if cached and (now - cached[0] < _BARS_CACHE_TTL):
        return cached[1]

    sess = _get_session()
    candidates = [yf_sym]
    if yf_sym.endswith(".NS"):
        candidates.append(yf_sym[:-3] + ".BO")

    for cand in candidates:
        try:
            url = f"https://query1.finance.yahoo.com/v8/finance/chart/{cand}?range=60d&interval=5m"
            resp = sess.get(url, timeout=10)
            if resp.status_code != 200:
                continue
            payload = resp.json()
            res = ((payload.get("chart") or {}).get("result") or [None])[0]
            if not res:
                continue
            ts_list = res.get("timestamp") or []
            q = ((res.get("indicators") or {}).get("quote") or [{}])[0]
            opens = q.get("open") or []
            highs = q.get("high") or []
            lows = q.get("low") or []
            closes = q.get("close") or []

            bars: List[Dict[str, Any]] = []
            for i, ts in enumerate(ts_list):
                if i >= len(closes):
                    break
                o = opens[i] if i < len(opens) else None
                h = highs[i] if i < len(highs) else None
                l = lows[i] if i < len(lows) else None
                c = closes[i] if i < len(closes) else None
                if o is None or h is None or l is None or c is None or h < l or o <= 0:
                    continue
                dt = datetime.datetime.fromtimestamp(int(ts), tz=IST)
                bars.append({
                    "time": dt,
                    "open": float(o),
                    "high": float(h),
                    "low": float(l),
                    "close": float(c),
                })

            if len(bars) >= 50:
                _bars_cache[yf_sym] = (now, bars)
                return bars
        except Exception as e:
            logger.debug(f"Failed 60d 5m fetch for {cand}: {e}")

    raise ValueError(f"Could not load 60-day 5m history for {symbol}")


def _group_sessions(bars: Sequence[Dict[str, Any]]) -> List[List[Dict[str, Any]]]:
    by_day: Dict[datetime.date, List[Dict[str, Any]]] = defaultdict(list)
    for bar in bars:
        dt = bar["time"]
        minute_of_day = dt.hour * 60 + dt.minute
        if 9 * 60 + 15 <= minute_of_day <= 15 * 60 + 30:
            by_day[dt.date()].append(bar)
    sessions: List[List[Dict[str, Any]]] = []
    for day in sorted(by_day):
        sess = sorted(by_day[day], key=lambda b: b["time"])
        if len(sess) >= MIN_BARS_FULL_SESSION:
            sessions.append(sess[:BARS_PER_SESSION])
    return sessions


def _ratios(session: Sequence[Dict[str, Any]], prev_close: Optional[float]) -> List[Tuple[float, float, float, float]]:
    out = []
    ref = prev_close
    for bar in session:
        if ref is None or ref <= 0:
            ref = bar["open"]
        out.append((bar["open"] / ref, bar["high"] / ref, bar["low"] / ref, bar["close"] / ref))
        ref = bar["close"]
    return out


def _check_levels(entry: float, stop: float, target: float, direction: str) -> Tuple[float, float]:
    if direction not in ("long", "short"):
        raise ValueError("Direction must be 'long' or 'short'")
    if entry <= 0 or stop <= 0 or target <= 0:
        raise ValueError("Entry, stop, and target must be positive numbers")
    if direction == "long" and not stop < entry < target:
        raise ValueError("For Long (CALL): Stop < Entry < Target is required")
    if direction == "short" and not target < entry < stop:
        raise ValueError("For Short (PUT): Target < Entry < Stop is required")
    risk = abs(entry - stop)
    reward = abs(target - entry)
    if risk <= 0:
        raise ValueError("Stop is too close to entry")
    return risk, reward


def _touches_stop(low: float, high: float, stop: float, direction: str) -> bool:
    return low <= stop if direction == "long" else high >= stop


def _touches_target(low: float, high: float, target: float, direction: str) -> bool:
    return high >= target if direction == "long" else low <= target


def _signed_r(final_price: float, entry: float, risk: float, direction: str) -> float:
    move = (final_price - entry) if direction == "long" else (entry - final_price)
    return move / risk


def _compute_verdict(target_first_pct: float, stop_first_pct: float, reward_risk: float) -> Dict[str, Any]:
    decisive = target_first_pct + stop_first_pct
    break_even = 100.0 / (1.0 + reward_risk)
    if decisive <= 0:
        return {
            "decisive_target_pct": 0.0,
            "break_even_pct": round(break_even, 1),
            "edge_pts": 0.0,
            "verdict": "coin flip",
        }
    decisive_target = 100.0 * target_first_pct / decisive
    edge = decisive_target - break_even
    mag = abs(edge)
    if mag < 5:
        label = "coin flip"
    elif mag < 15:
        label = "leans"
    else:
        label = "strongly"
    if edge < 0 and mag >= 5:
        label = f"{label} against"
    return {
        "decisive_target_pct": round(decisive_target, 1),
        "break_even_pct": round(break_even, 1),
        "edge_pts": round(edge, 1),
        "verdict": label,
    }


def _histogram(outcomes: List[float], lo_r: float = -1.5, hi_r: float = 3.0, bins: int = 18) -> List[Dict[str, Any]]:
    if not outcomes:
        return []
    step = (hi_r - lo_r) / bins
    counts = [0] * bins
    for val in outcomes:
        clamped = max(lo_r, min(hi_r - 1e-6, val))
        idx = int((clamped - lo_r) / step)
        idx = max(0, min(bins - 1, idx))
        counts[idx] += 1
    total = len(outcomes)
    result = []
    for i in range(bins):
        b_start = lo_r + i * step
        b_end = b_start + step
        mid = (b_start + b_end) / 2.0
        result.append({
            "bucket": f"{b_start:+.1f}R",
            "mid": round(mid, 2),
            "count": counts[i],
            "pct": round((counts[i] / total) * 100.0, 2),
        })
    return result


# ─────────────────────────────────────────────────────────────────────────────
# Quick Levels Pre-Fill (Today's 15m ORB High/Low & Live Price)
# ─────────────────────────────────────────────────────────────────────────────
def get_quick_levels(symbol: str = "^NSEI") -> Dict[str, Any]:
    bars = fetch_bars_5m_60d(symbol)
    sessions = _group_sessions(bars)
    latest = bars[-75:]
    # Group latest day bars
    last_date = bars[-1]["time"].date()
    today_bars = [b for b in bars if b["time"].date() == last_date]
    orb3 = today_bars[:3] if len(today_bars) >= 3 else latest[:3]
    orb_hi = round(max(b["high"] for b in orb3), 2)
    orb_lo = round(min(b["low"] for b in orb3), 2)
    midpoint = round((orb_hi + orb_lo) / 2.0, 2)
    ltp = round(bars[-1]["close"], 2)

    # Suggest realistic intraday risk distance (~0.25%-0.45% so 1R/2R fits a single NSE session)
    orb_half = round((orb_hi - orb_lo) * 0.5, 2)
    risk_pad = min(max(orb_half, round(ltp * 0.0025, 2)), round(ltp * 0.0045, 2))
    risk_pad = max(0.5, risk_pad)
    long_entry = ltp
    long_stop = round(ltp - risk_pad, 2)
    long_target = round(long_entry + 2.0 * risk_pad, 2)

    short_entry = ltp
    short_stop = round(ltp + risk_pad, 2)
    short_target = round(short_entry - 2.0 * risk_pad, 2)

    return {
        "symbol": symbol.upper(),
        "ltp": ltp,
        "session_date": str(last_date),
        "sessions_available": len(sessions),
        "orb15_high": orb_hi,
        "orb15_low": orb_lo,
        "midpoint": midpoint,
        "long": {"entry": long_entry, "stop": long_stop, "target": long_target},
        "short": {"entry": short_entry, "stop": short_stop, "target": short_target},
    }


# ─────────────────────────────────────────────────────────────────────────────
# Monte Carlo Time Machine (10,000 Replays)
# ─────────────────────────────────────────────────────────────────────────────
def run_time_machine(
    symbol: str,
    entry: float,
    stop: float,
    target: float,
    direction: str = "long",
    n: int = DEFAULT_N,
    start_index: int = FIRST_TRADE_INDEX,
    brokerage_per_order: float = DEFAULT_BROKERAGE,
    slippage_bps: float = DEFAULT_SLIPPAGE_BPS,
    seed: int = DEFAULT_SEED,
) -> Dict[str, Any]:
    risk, reward = _check_levels(float(entry), float(stop), float(target), direction)
    n = max(100, min(20000, int(n)))
    bars = fetch_bars_5m_60d(symbol)
    sessions = _group_sessions(bars)
    if len(sessions) < MIN_SESSIONS:
        raise ValueError(f"Need at least {MIN_SESSIONS} full 5m sessions, got {len(sessions)}")

    sessions = sessions[-POOL_DAYS:]
    pool: Dict[int, List[Tuple[float, float, float, float]]] = defaultdict(list)
    prev_close: Optional[float] = None
    for sess in sessions:
        for idx, ratio in enumerate(_ratios(sess, prev_close)):
            pool[idx].append(ratio)
        prev_close = sess[-1]["close"]

    rng = random.Random(seed)
    target_first = 0
    stop_first = 0
    neither = 0
    total_r = 0.0
    total_r_net = 0.0
    outcomes: List[float] = []
    outcomes_net: List[float] = []

    slip_factor = float(slippage_bps) / 10000.0
    base_cost = 2.0 * float(brokerage_per_order) + 2.0 * float(entry) * slip_factor

    for _ in range(n):
        price = float(entry)
        outcome: Optional[float] = None
        for idx in range(start_index, FLAT_BY_INDEX + 1):
            cands: List[Tuple[float, float, float, float]] = []
            for j in (idx - 2, idx - 1, idx, idx + 1, idx + 2):
                cands.extend(pool.get(j, []))
            if not cands:
                break
            _, h_r, l_r, c_r = rng.choice(cands)
            bar_lo = price * l_r
            bar_hi = price * h_r
            if _touches_stop(bar_lo, bar_hi, stop, direction):
                outcome = -1.0
                break
            if _touches_target(bar_lo, bar_hi, target, direction):
                outcome = reward / risk
                break
            price = price * c_r

        if outcome is None:
            neither += 1
            outcome = _signed_r(price, entry, risk, direction)
            exit_px = price
        elif outcome > 0:
            target_first += 1
            exit_px = float(target)
        else:
            stop_first += 1
            exit_px = float(stop)

        cost_rs = base_cost + abs(exit_px - float(entry)) * slip_factor
        outcome_net = outcome - (cost_rs / risk)
        total_r += outcome
        total_r_net += outcome_net
        outcomes.append(outcome)
        outcomes_net.append(outcome_net)

    tf_pct = round(100.0 * target_first / n, 1)
    sf_pct = round(100.0 * stop_first / n, 1)
    ne_pct = round(100.0 * neither / n, 1)
    avg_r = round(total_r / n, 3)
    avg_r_net = round(total_r_net / n, 3)
    rr = round(reward / risk, 2)
    verdict_info = _compute_verdict(tf_pct, sf_pct, reward / risk)

    # Cost sensitivity grid (Brokerage x Slippage)
    cost_scenarios = []
    for br in BROKERAGE_SCENARIOS:
        for sl in SLIPPAGE_SCENARIOS:
            sf = sl / 10000.0
            c_rs = 2.0 * br + 2.0 * float(entry) * sf
            c_r = c_rs / risk if risk else 0.0
            cost_scenarios.append({
                "brokerage": br,
                "slippage_bps": sl,
                "cost_rs": round(c_rs, 2),
                "cost_r": round(c_r, 3),
                "avg_r_gross": avg_r,
                "avg_r_net": round(avg_r - c_r, 3),
            })

    return {
        "ok": True,
        "symbol": symbol.upper(),
        "direction": direction,
        "entry": round(float(entry), 2),
        "stop": round(float(stop), 2),
        "target": round(float(target), 2),
        "n": n,
        "sessions_in_pool": len(sessions),
        "first_day": str(sessions[0][0]["time"].date()),
        "last_day": str(sessions[-1][-1]["time"].date()),
        "target_first_pct": tf_pct,
        "stop_first_pct": sf_pct,
        "neither_pct": ne_pct,
        "avg_r": avg_r,
        "avg_r_net": avg_r_net,
        "reward_risk": rr,
        "best_case_r": round(reward / risk, 2),
        "worst_case_r": -1.0,
        "brokerage_per_order": float(brokerage_per_order),
        "slippage_bps": float(slippage_bps),
        **verdict_info,
        "histogram": _histogram(outcomes),
        "histogram_net": _histogram(outcomes_net),
        "cost_scenarios": cost_scenarios,
        "limitations": MC_LIMITATIONS,
    }


# ─────────────────────────────────────────────────────────────────────────────
# Historical Session Backtest (Real 60-Day 5m Replay: ORB15, ORB30, Channel)
# ─────────────────────────────────────────────────────────────────────────────
def run_historical_backtest(
    symbol: str = "^NSEI",
    strategy: str = "orb15",
    direction: str = "both",
    brokerage_per_order: float = DEFAULT_BROKERAGE,
    slippage_bps: float = DEFAULT_SLIPPAGE_BPS,
    qty: int = 1,
) -> Dict[str, Any]:
    if strategy not in STRATEGIES:
        raise ValueError(f"Unknown strategy {strategy!r}")
    bars = fetch_bars_5m_60d(symbol)
    sessions = _group_sessions(bars)
    if len(sessions) < MIN_SESSIONS:
        raise ValueError(f"Need at least {MIN_SESSIONS} full 5m sessions, got {len(sessions)}")

    slip_factor = float(slippage_bps) / 10000.0
    qty = max(1, int(qty))

    def _run_dir(dir_side: str) -> Dict[str, Any]:
        trades: List[Dict[str, Any]] = []
        equity = 0.0
        peak = 0.0
        max_dd = 0.0
        wins = losses = neithers = 0
        sum_r = sum_r_net = 0.0

        for sess in sessions:
            window_bars = 3 if strategy in ("orb15", "channel") else 6
            if len(sess) <= window_bars + 1:
                continue
            flat_idx = min(FLAT_BY_INDEX, len(sess) - 1)

            entry_px: Optional[float] = None
            stop_px: Optional[float] = None
            target_px: Optional[float] = None
            entry_idx: Optional[int] = None

            for idx in range(window_bars, flat_idx):
                left = (idx - 6) if strategy == "channel" else 0
                left = max(0, left)
                rng_slice = sess[left:idx]
                if not rng_slice:
                    continue
                hi_lvl = max(b["high"] for b in rng_slice)
                lo_lvl = min(b["low"] for b in rng_slice)
                mid_lvl = round((hi_lvl + lo_lvl) / 2.0, 2)
                bar_close = sess[idx]["close"]

                if dir_side == "long" and bar_close > hi_lvl and bar_close > mid_lvl:
                    entry_px = bar_close
                    stop_px = mid_lvl
                    target_px = round(entry_px + 2.0 * (entry_px - stop_px), 2)
                    entry_idx = idx
                    break
                if dir_side == "short" and bar_close < lo_lvl and bar_close < mid_lvl:
                    entry_px = bar_close
                    stop_px = mid_lvl
                    target_px = round(entry_px - 2.0 * (stop_px - entry_px), 2)
                    entry_idx = idx
                    break

            if entry_px is None or stop_px is None or target_px is None or entry_idx is None:
                continue

            risk = abs(entry_px - stop_px)
            if risk <= 0:
                continue

            exit_px = sess[flat_idx]["close"]
            exit_reason = "15:15 flat"
            exit_time = sess[flat_idx]["time"].strftime("%H:%M")

            for bar in sess[entry_idx + 1: flat_idx + 1]:
                if _touches_stop(bar["low"], bar["high"], stop_px, dir_side):
                    exit_px = stop_px
                    exit_reason = "Stop Loss"
                    exit_time = bar["time"].strftime("%H:%M")
                    break
                if _touches_target(bar["low"], bar["high"], target_px, dir_side):
                    exit_px = target_px
                    exit_reason = "Target (2R)"
                    exit_time = bar["time"].strftime("%H:%M")
                    break

            r_mult = _signed_r(exit_px, entry_px, risk, dir_side)
            if exit_reason == "Target (2R)":
                wins += 1
            elif exit_reason == "Stop Loss":
                losses += 1
            else:
                neithers += 1

            gross = ((exit_px - entry_px) if dir_side == "long" else (entry_px - exit_px)) * qty
            cost = 2.0 * float(brokerage_per_order) + (entry_px + exit_px) * qty * slip_factor
            net = gross - cost
            r_net = r_mult - (cost / (risk * qty))

            equity += net
            peak = max(peak, equity)
            dd = peak - equity
            max_dd = max(max_dd, dd)
            sum_r += r_mult
            sum_r_net += r_net

            trades.append({
                "date": str(sess[0]["time"].date()),
                "direction": dir_side,
                "entry_time": sess[entry_idx]["time"].strftime("%H:%M"),
                "exit_time": exit_time,
                "entry": round(entry_px, 2),
                "stop": round(stop_px, 2),
                "target": round(target_px, 2),
                "exit_price": round(exit_px, 2),
                "exit_reason": exit_reason,
                "r_multiple": round(r_mult, 2),
                "gross_pnl": round(gross, 2),
                "cost": round(cost, 2),
                "net_pnl": round(net, 2),
                "equity": round(equity, 2),
            })

        fires = len(trades)
        decisive = wins + losses
        win_pct = round((wins / fires) * 100.0, 1) if fires else 0.0
        dec_pct = round((wins / decisive) * 100.0, 1) if decisive else 0.0
        return {
            "direction": dir_side,
            "sessions": len(sessions),
            "fires": fires,
            "target_wins": wins,
            "stop_losses": losses,
            "neither": neithers,
            "win_pct": win_pct,
            "decisive_win_pct": dec_pct,
            "avg_r": round(sum_r / fires, 3) if fires else 0.0,
            "avg_r_net": round(sum_r_net / fires, 3) if fires else 0.0,
            "net_pnl": round(equity, 2),
            "max_drawdown": round(max_dd, 2),
            "trades": trades,
        }

    dirs = ["long", "short"] if direction == "both" else [direction]
    by_dir = {d: _run_dir(d) for d in dirs}

    # Combine chronological equity curve when both directions run
    all_trades = []
    for d in dirs:
        all_trades.extend(by_dir[d]["trades"])
    all_trades.sort(key=lambda t: (t["date"], t["entry_time"]))

    eq = 0.0
    pk = 0.0
    comb_dd = 0.0
    equity_curve = []
    for tr in all_trades:
        eq += tr["net_pnl"]
        pk = max(pk, eq)
        comb_dd = max(comb_dd, pk - eq)
        equity_curve.append({"date": f"{tr['date']} {tr['direction'][0].upper()}", "equity": round(eq, 2), "r": tr["r_multiple"]})

    return {
        "ok": True,
        "symbol": symbol.upper(),
        "strategy": strategy,
        "strategy_label": STRATEGIES[strategy],
        "first_day": str(sessions[0][0]["time"].date()),
        "last_day": str(sessions[-1][-1]["time"].date()),
        "sessions": len(sessions),
        "qty": qty,
        "directions": by_dir,
        "combined": {
            "fires": len(all_trades),
            "target_wins": sum(by_dir[d]["target_wins"] for d in dirs),
            "stop_losses": sum(by_dir[d]["stop_losses"] for d in dirs),
            "neither": sum(by_dir[d]["neither"] for d in dirs),
            "net_pnl": round(eq, 2),
            "max_drawdown": round(comb_dd, 2),
        },
        "equity_curve": equity_curve,
        "trades": list(reversed(all_trades)),  # newest first for table display
    }


_MWS_TF_MAP = {
    "1m": ("1m", "5d", 60),
    "5m": ("5m", "30d", 300),
    "15m": ("15m", "60d", 900),
    "1h": ("60m", "6mo", 3600),
    "1D": ("1d", "2y", 86400),
    "1W": ("1wk", "5y", 604800),
    "1M": ("1mo", "10y", 2592000),
}


def fetch_mws_chart_bars(symbol: str = "RELIANCE", tf: str = "5m") -> Dict[str, Any]:
    """Fetch columnar OHLCV bars formatted directly for MWS Charts canvas engine."""
    norm_tf = tf if tf in _MWS_TF_MAP else "5m"
    interval, rng, tf_sec = _MWS_TF_MAP[norm_tf]
    yf_sym = _resolve_yahoo_symbol(symbol)
    sess = _get_session()

    candidates = [yf_sym]
    if yf_sym.endswith(".NS"):
        candidates.append(yf_sym[:-3] + ".BO")

    for cand in candidates:
        try:
            url = f"https://query1.finance.yahoo.com/v8/finance/chart/{cand}?interval={interval}&range={rng}&_t={int(time.time() * 1000)}"
            resp = sess.get(url, timeout=10)
            if resp.status_code != 200:
                continue
            payload = resp.json()
            res = ((payload.get("chart") or {}).get("result") or [None])[0]
            if not res:
                continue

            meta = res.get("meta") or {}
            ts_list = res.get("timestamp") or []
            q = ((res.get("indicators") or {}).get("quote") or [{}])[0]
            opens = q.get("open") or []
            highs = q.get("high") or []
            lows = q.get("low") or []
            closes = q.get("close") or []
            vols = q.get("volume") or []

            t_arr: List[int] = []
            o_arr: List[float] = []
            h_arr: List[float] = []
            l_arr: List[float] = []
            c_arr: List[float] = []
            v_arr: List[int] = []
            last_t = -1

            for i, ts in enumerate(ts_list):
                if i >= len(closes):
                    break
                o = opens[i] if i < len(opens) else None
                h = highs[i] if i < len(highs) else None
                l = lows[i] if i < len(lows) else None
                c = closes[i] if i < len(closes) else None
                v = vols[i] if i < len(vols) and vols[i] is not None else 0
                if o is None or h is None or l is None or c is None:
                    continue
                t_sec = int(ts)
                if t_sec <= last_t:
                    continue
                last_t = t_sec
                t_arr.append(t_sec)
                o_arr.append(round(float(o), 2))
                h_arr.append(round(float(h), 2))
                l_arr.append(round(float(l), 2))
                c_arr.append(round(float(c), 2))
                v_arr.append(int(v))

            if len(t_arr) < 2:
                continue

            ltp = float(meta.get("regularMarketPrice") or c_arr[-1])
            prev_close = float(meta.get("chartPreviousClose") or meta.get("previousClose") or c_arr[0])
            chg = round(ltp - prev_close, 2)
            chg_pct = round((chg / prev_close * 100.0), 2) if prev_close > 0 else 0.0
            exch = "BSE" if cand.endswith(".BO") or cand == "^BSESN" else "NSE"

            return {
                "symbol": symbol.strip().upper(),
                "yf_symbol": cand,
                "name": meta.get("shortName") or meta.get("longName") or symbol.strip().upper(),
                "exchange": exch,
                "tf": norm_tf,
                "tfSec": tf_sec,
                "ltp": round(ltp, 2),
                "prev_close": round(prev_close, 2),
                "change": chg,
                "change_pct": chg_pct,
                "bars": {
                    "time": t_arr,
                    "open": o_arr,
                    "high": h_arr,
                    "low": l_arr,
                    "close": c_arr,
                    "volume": v_arr,
                },
            }
        except Exception as exc:
            logger.debug(f"MWS chart bars error for {cand}: {exc}")

    raise ValueError(f"Chart history unavailable for {symbol} ({tf})")

"""
Tredye Order-Block & Order-Flow Engine (Python Port of rohitprasad-code/tredye-noti)
Implements:
  - Intraday Tape Flow stats (VWAP, Volume-at-Price POC, VAH/VAL 70% Value Area, CVD, Buy%)
  - 5-Signal Confluence & Percentile-Normalized Strength Scoring (0-100)
  - Automated Bullish / Bearish Order Block Detection with No-Lookahead Trailing ATR
  - Backtest-Derived OB Quality Scoring (0-100) & Reference Plan (Stop = 0.5x ATR, T1/T2, FVG)
  - Live NSE F&O Universe Scanner + Volume-at-Price Tile Ladder
"""
import datetime
import logging
import math
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Dict, List, Optional, Tuple

import requests
from requests.adapters import HTTPAdapter

logger = logging.getLogger(__name__)

# ─────────────────────────────────────────────────────────────────────────────
# NSE F&O Liquid Universe (Sector-tagged, mirroring tredye-noti focus stocks)
# ─────────────────────────────────────────────────────────────────────────────
OB_UNIVERSE: List[Tuple[str, str]] = [
    ("RELIANCE", "Energy"),
    ("TCS", "IT"),
    ("HDFCBANK", "Banking"),
    ("ICICIBANK", "Banking"),
    ("INFY", "IT"),
    ("SBIN", "Banking"),
    ("BHARTIARTL", "Telecom"),
    ("AXISBANK", "Banking"),
    ("KOTAKBANK", "Banking"),
    ("LT", "Infra"),
    ("ITC", "FMCG"),
    ("HINDUNILVR", "FMCG"),
    ("TMPV", "Auto"),
    ("MARUTI", "Auto"),
    ("M&M", "Auto"),
    ("BAJFINANCE", "Finance"),
    ("SUNPHARMA", "Pharma"),
    ("CIPLA", "Pharma"),
    ("DRREDDY", "Pharma"),
    ("TATASTEEL", "Metals"),
    ("JSWSTEEL", "Metals"),
    ("HINDALCO", "Metals"),
    ("NTPC", "Power"),
    ("POWERGRID", "Power"),
    ("ONGC", "Energy"),
    ("COALINDIA", "Metals"),
    ("WIPRO", "IT"),
    ("HCLTECH", "IT"),
    ("TECHM", "IT"),
    ("TITAN", "Consumer"),
    ("TRENT", "Consumer"),
    ("ASIANPAINT", "Consumer"),
    ("ADANIENT", "Infra"),
    ("ADANIPORTS", "Infra"),
    ("HAL", "Defence"),
    ("BEL", "Defence"),
    ("ETERNAL", "Consumer"),
    ("INDIGO", "Aviation"),
    ("DLF", "Realty"),
    ("BAJAJ-AUTO", "Auto"),
]

# Symbol aliases for display consistency
_DISPLAY_ALIAS = {"TMPV": "TATAMOTORS", "ETERNAL": "ZOMATO"}
_FETCH_ALIAS = {"TATAMOTORS": "TMPV", "ZOMATO": "ETERNAL", "HDFC": "HDFCBANK"}

# OB_RULES from rohitprasad-code/tredye-noti/src/engine/orderblocks.js
OB_RULES = {
    "max_dist_pct": 1.5,
    "max_zone_atr": 2.5,
    "ideal_zone_atr": (0.5, 1.5),
    "stale_bars": 60,
    "aging_bars": 30,
    "strong_impulse": 5.0,
    "extreme_impulse": 8.0,
    "stop_atr": 0.5,
    "late_minute_ist": 14 * 60 + 30,
    "atr_lookback": 14,
}

# NEUTRAL_BANDS from rohitprasad-code/tredye-noti/src/engine/flow.js
NEUTRAL_BANDS = {
    "price_pct": 0.03,
    "buy_pct": 1.0,
    "imb_pct": 2.0,
    "cvd_vol_frac": 0.001,
}

SCALE_FLOORS = {
    "buy_edge": 5.0,
    "vwap_atr": 0.5,
    "vwap_pct": 0.25,
}

_IST_TZ = datetime.timezone(datetime.timedelta(hours=5, minutes=30))
_session_local = threading.local()
_universe_cache: Dict[str, Any] = {"ts": 0.0, "data": None}
_UNIVERSE_CACHE_TTL = 15.0  # seconds


def _get_http_session() -> requests.Session:
    s = getattr(_session_local, "session", None)
    if s is None:
        s = requests.Session()
        adapter = HTTPAdapter(pool_connections=20, pool_maxsize=20)
        s.mount("https://", adapter)
        s.mount("http://", adapter)
        s.headers.update({
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
            "Accept": "application/json",
            "Cache-Control": "no-cache",
        })
        _session_local.session = s
    return s


def _format_ist_time(ts_sec: int) -> str:
    try:
        dt = datetime.datetime.fromtimestamp(int(ts_sec), tz=_IST_TZ)
        return dt.strftime("%H:%M")
    except Exception:
        return ""


def _ist_date(ts_sec: int) -> str:
    try:
        return datetime.datetime.fromtimestamp(int(ts_sec), tz=_IST_TZ).strftime("%Y-%m-%d")
    except Exception:
        return ""


def _ist_minute_now(now_ms: Optional[int] = None) -> int:
    ts = (now_ms / 1000.0) if now_ms else time.time()
    dt = datetime.datetime.fromtimestamp(ts, tz=_IST_TZ)
    return dt.hour * 60 + dt.minute


# ─────────────────────────────────────────────────────────────────────────────
# Yahoo v8 Intraday 5m Candle Fetcher (Latest Full NSE Session + Trailing Bars)
# ─────────────────────────────────────────────────────────────────────────────
def fetch_intraday_candles(symbol: str, interval: str = "5m", range_str: str = "5d") -> Optional[Dict[str, Any]]:
    """Fetch recent intraday OHLCV candles for an NSE symbol via Yahoo Finance v8."""
    clean = symbol.replace("^", "").replace(".NS", "").replace(".BO", "").upper()
    yf_base = _FETCH_ALIAS.get(clean, clean)
    sess = _get_http_session()

    for suffix in (".NS", ".BO"):
        yf_sym = f"{yf_base}{suffix}"
        try:
            url = (
                f"https://query1.finance.yahoo.com/v8/finance/chart/{yf_sym}"
                f"?interval={interval}&range={range_str}&_t={int(time.time() * 1000)}"
            )
            resp = sess.get(url, timeout=5)
            if resp.status_code != 200:
                continue
            data = resp.json()
            res_list = (data.get("chart") or {}).get("result") or []
            if not res_list:
                continue
            item = res_list[0] or {}
            meta = item.get("meta") or {}
            timestamps = item.get("timestamp") or []
            quote = ((item.get("indicators") or {}).get("quote") or [{}])[0]
            opens = quote.get("open") or []
            highs = quote.get("high") or []
            lows = quote.get("low") or []
            closes = quote.get("close") or []
            vols = quote.get("volume") or []

            candles: List[List[float]] = []
            for i, ts in enumerate(timestamps):
                if i >= len(closes):
                    break
                o = opens[i] if i < len(opens) else None
                h = highs[i] if i < len(highs) else None
                l = lows[i] if i < len(lows) else None
                c = closes[i] if i < len(closes) else None
                v = vols[i] if i < len(vols) and vols[i] is not None else 0
                if o is None or h is None or l is None or c is None:
                    continue
                candles.append([int(ts), float(o), float(h), float(l), float(c), float(v)])

            if len(candles) < 8:
                continue

            # Split latest trading session date
            latest_date = _ist_date(candles[-1][0])
            session_candles = [c for c in candles if _ist_date(c[0]) == latest_date]
            if len(session_candles) < 5:
                session_candles = candles[-75:]

            # Compute session prev close from prior session's last bar when available
            prior_candles = [c for c in candles if _ist_date(c[0]) < latest_date]
            ltp = float(meta.get("regularMarketPrice") or session_candles[-1][4])
            prev_close = float(
                (prior_candles[-1][4] if prior_candles else None)
                or meta.get("chartPreviousClose")
                or meta.get("previousClose")
                or session_candles[0][1]
            )
            chg_pct = round(((ltp - prev_close) / prev_close * 100.0), 2) if prev_close > 0 else 0.0

            return {
                "symbol": _DISPLAY_ALIAS.get(clean, clean),
                "raw_symbol": clean,
                "ltp": round(ltp, 2),
                "prev_close": round(prev_close, 2),
                "chg_pct": chg_pct,
                "volume": int(meta.get("regularMarketVolume") or sum(c[5] for c in session_candles)),
                "session_date": latest_date,
                "candles": session_candles,
                "all_candles": candles[-120:],
                "market_time": int(meta.get("regularMarketTime") or candles[-1][0]) * 1000,
                "company_name": meta.get("shortName") or meta.get("longName") or clean,
            }
        except Exception as e:
            logger.debug(f"Intraday candle fetch failed for {yf_sym}: {e}")
    return None


# ─────────────────────────────────────────────────────────────────────────────
# 1. Tape Flow & Volume-at-Price Profile (src/engine/tape-flow.js)
# ─────────────────────────────────────────────────────────────────────────────
def compute_tape_flow_and_profile(candles: List[List[float]], bins: int = 32) -> Optional[Dict[str, Any]]:
    """Compute VWAP, POC, 70% Value Area (VAH/VAL), CVD, Buy%, and Volume-at-Price Ladder."""
    bars = [c for c in candles if len(c) >= 6 and c[2] >= c[3] and c[4] > 0]
    if len(bars) < 3:
        return None

    lo = min(c[3] for c in bars)
    hi = max(c[2] for c in bars)
    cum_pv = 0.0
    cum_v = 0.0
    total_vol = 0.0
    up_vol = 0.0
    down_vol = 0.0
    cvd = 0.0
    prev_close: Optional[float] = None
    vwap_series: List[float] = []
    cvd_series: List[float] = []

    for c in bars:
        o, h, l, cl, v = c[1], c[2], c[3], c[4], max(0.0, c[5])
        eff_v = v if v > 0 else 1.0
        tp = (h + l + cl) / 3.0
        cum_pv += tp * eff_v
        cum_v += eff_v
        vwap_series.append(round(cum_pv / cum_v, 2))

        total_vol += v
        if cl > o:
            bar_dir = 1
        elif cl < o:
            bar_dir = -1
        elif prev_close is not None:
            bar_dir = 1 if cl > prev_close else (-1 if cl < prev_close else 0)
        else:
            bar_dir = 0

        if bar_dir > 0:
            up_vol += v
        elif bar_dir < 0:
            down_vol += v
        cvd += bar_dir * v
        cvd_series.append(round(cvd))
        prev_close = cl

    vwap = round(vwap_series[-1], 2) if vwap_series else bars[-1][4]
    buy_pct = round((up_vol / (up_vol + down_vol)) * 100.0, 2) if (up_vol + down_vol) > 0 else 50.0

    # Volume-at-Price Profile across `bins` levels
    span = hi - lo
    vap_total = [0.0] * bins
    vap_buy = [0.0] * bins
    vap_sell = [0.0] * bins
    step = (span / bins) if span > 0 else 1.0

    if span > 0:
        prev_c2: Optional[float] = None
        for c in bars:
            o, h, l, cl, v = c[1], c[2], c[3], c[4], max(0.0, c[5])
            if v <= 0:
                prev_c2 = cl
                continue
            is_buy = (cl > o) or (cl == o and prev_c2 is not None and cl >= prev_c2)
            a = (l - lo) / step
            b = (h - lo) / step
            if b - a < 1e-9:
                idx = min(bins - 1, max(0, int(a)))
                vap_total[idx] += v
                if is_buy:
                    vap_buy[idx] += v
                else:
                    vap_sell[idx] += v
            else:
                start_k = max(0, int(math.floor(a)))
                end_k = min(bins - 1, int(math.floor(b)))
                for k in range(start_k, end_k + 1):
                    ov = min(b, k + 1) - max(a, k)
                    if ov > 0:
                        share = v * ov / (b - a)
                        vap_total[k] += share
                        if is_buy:
                            vap_buy[k] += share
                        else:
                            vap_sell[k] += share
            prev_c2 = cl

    best_idx = max(range(bins), key=lambda k: vap_total[k]) if sum(vap_total) > 0 else bins // 2
    poc = round(lo + (best_idx + 0.5) * step, 2) if span > 0 else round(lo, 2)

    # 70% Value Area expansion around POC (VAH / VAL)
    total_prof_vol = sum(vap_total)
    va_indices = {best_idx}
    va_vol = vap_total[best_idx]
    left_idx = best_idx - 1
    right_idx = best_idx + 1
    target_va = total_prof_vol * 0.70
    while va_vol < target_va and (left_idx >= 0 or right_idx < bins):
        l_val = vap_total[left_idx] if left_idx >= 0 else -1.0
        r_val = vap_total[right_idx] if right_idx < bins else -1.0
        if r_val >= l_val and right_idx < bins:
            va_indices.add(right_idx)
            va_vol += r_val
            right_idx += 1
        elif left_idx >= 0:
            va_indices.add(left_idx)
            va_vol += l_val
            left_idx -= 1
        else:
            break

    val_price = round(lo + min(va_indices) * step, 2) if span > 0 else round(lo, 2)
    vah_price = round(lo + (max(va_indices) + 1) * step, 2) if span > 0 else round(hi, 2)
    avg_bin_vol = (total_prof_vol / max(1, sum(1 for x in vap_total if x > 0))) if total_prof_vol > 0 else 1.0

    # Highest price at top (for Order Block tile ladder UI)
    ladder = []
    for k in range(bins - 1, -1, -1):
        p_low = round(lo + k * step, 2)
        p_high = round(lo + (k + 1) * step, 2)
        p_mid = round((p_low + p_high) / 2.0, 2)
        tv = round(vap_total[k])
        bv = round(vap_buy[k])
        sv = round(vap_sell[k])
        ladder.append({
            "low": p_low,
            "high": p_high,
            "mid": p_mid,
            "vol": tv,
            "buy_vol": bv,
            "sell_vol": sv,
            "ratio_avg": round(vap_total[k] / avg_bin_vol, 2) if avg_bin_vol > 0 else 0.0,
            "is_poc": k == best_idx,
            "in_va": k in va_indices,
        })

    return {
        "vwap": vwap,
        "poc": poc,
        "vah": vah_price,
        "val": val_price,
        "cvd": round(cvd),
        "buy_pct": buy_pct,
        "volume": round(total_vol),
        "vwap_series": vwap_series,
        "cvd_series": cvd_series,
        "ladder": ladder,
        "day_high": round(hi, 2),
        "day_low": round(lo, 2),
    }


# ─────────────────────────────────────────────────────────────────────────────
# 2. Order Block Detection & Actionable Selection (src/engine/orderblocks.js)
# ─────────────────────────────────────────────────────────────────────────────
def detect_order_blocks(candles: List[List[float]], max_blocks: int = 6, atr_lookback: int = 14) -> List[Dict[str, Any]]:
    """Detect Bullish and Bearish Order Blocks with trailing no-lookahead ATR."""
    if not candles or len(candles) < 8:
        return []

    range_prefix = [0.0]
    for c in candles:
        range_prefix.append(range_prefix[-1] + max(0.0, c[2] - c[3]))

    def trailing_avg_range(idx: int) -> float:
        start = max(0, idx - atr_lookback)
        cnt = idx - start
        avg = (range_prefix[idx] - range_prefix[start]) / cnt if cnt > 0 else 0.0
        return avg if avg > 0 else max(1e-6, abs(candles[idx][4]) * 0.0005)

    candidates: List[Dict[str, Any]] = []
    n = len(candles)
    for l in range(3, n - 1):
        r = candles[l]
        avg_range = trailing_avg_range(l)
        prev_win = candles[max(0, l - 6): l + 1]
        next_win = candles[l + 1: l + 4]
        if not next_win:
            continue

        for bull in (True, False):
            # Bullish OB = down candle; Bearish OB = up candle
            if bull and r[4] >= r[1]:
                continue
            if not bull and r[4] <= r[1]:
                continue

            if bull:
                extreme_close = max(c[4] for c in next_win)
                broke = extreme_close > max(c[2] for c in prev_win)
                move = extreme_close - r[3]
            else:
                extreme_close = min(c[4] for c in next_win)
                broke = extreme_close < min(c[3] for c in prev_win)
                move = r[2] - extreme_close

            if not broke or move < 1.8 * avg_range:
                continue

            rel_idx = next((idx for idx, c in enumerate(next_win) if c[4] == extreme_close), 0)
            break_idx = l + 1 + rel_idx
            top = round(r[2], 2)
            bot = round(r[3], 2)
            post_break = candles[break_idx + 1:]

            mit = any((c[3] <= top if bull else c[2] >= bot) for c in post_break)
            invalidated = any((c[4] < bot if bull else c[4] > top) for c in post_break)
            vol = sum(c[5] for c in next_win[: break_idx - l]) + r[5]

            # Detect adjacent Fair Value Gap (FVG)
            fvg = None
            if l + 2 < n:
                if bull and candles[l + 2][3] > r[2]:
                    fvg = {"bot": round(r[2], 2), "top": round(candles[l + 2][3], 2)}
                elif not bull and candles[l + 2][2] < r[3]:
                    fvg = {"bot": round(candles[l + 2][2], 2), "top": round(r[3], 2)}

            candidates.append({
                "bull": bull,
                "side": "BULL" if bull else "BEAR",
                "action": "BUY" if bull else "SELL",
                "i": l,
                "t": int(r[0]),
                "time_ist": _format_ist_time(r[0]),
                "top": top,
                "bot": bot,
                "mid": round((top + bot) / 2.0, 2),
                "vol": round(vol),
                "str": round(move / avg_range, 2),
                "mit": mit,
                "invalidated": invalidated,
                "break_idx": break_idx,
                "fvg": fvg,
            })

    # Unmitigated first, then highest impulse strength
    candidates.sort(key=lambda ob: (1 if ob["mit"] else 0, -ob["str"]))

    selected: List[Dict[str, Any]] = []
    for ob in candidates:
        overlaps = any(
            ex["bull"] == ob["bull"] and ob["bot"] <= ex["top"] and ob["top"] >= ex["bot"]
            for ex in selected
        )
        if not overlaps and len(selected) < max_blocks:
            selected.append(ob)
    return selected


def compute_ob_distance(ltp: float, ob: Dict[str, Any]) -> Optional[float]:
    if not ltp or not ob:
        return None
    if ob["bot"] <= ltp <= ob["top"]:
        return 0.0
    if ltp > ob["top"]:
        return round(((ltp - ob["top"]) / ltp) * 100.0, 3)
    return round(((ob["bot"] - ltp) / ltp) * 100.0, 3)


def score_ob_quality(ob: Dict[str, Any], atr: float, age_bars: int, ltp: float, vwap: float, now_ms: Optional[int] = None) -> Dict[str, Any]:
    q = 100
    notes: List[str] = []
    zone_atr = ((ob["top"] - ob["bot"]) / atr) if atr > 0 else None
    if zone_atr is not None:
        if zone_atr < OB_RULES["ideal_zone_atr"][0]:
            q -= 10
            notes.append("thin zone")
        elif zone_atr >= OB_RULES["ideal_zone_atr"][1]:
            q -= 10
            notes.append("wide zone")
    if age_bars >= OB_RULES["stale_bars"]:
        q -= 25
        notes.append("stale")
    elif age_bars >= OB_RULES["aging_bars"]:
        q -= 10
        notes.append("aging")
    if ob["str"] >= OB_RULES["extreme_impulse"]:
        q -= 35
        notes.append("extreme impulse")
    elif ob["str"] >= OB_RULES["strong_impulse"]:
        q -= 20
        notes.append("strong impulse")
    if vwap > 0 and ltp > 0:
        with_vwap = (ltp > vwap) if ob["bull"] else (ltp < vwap)
        if not with_vwap:
            q -= 15
            notes.append("against VWAP")
    if _ist_minute_now(now_ms) >= OB_RULES["late_minute_ist"]:
        q -= 15
        notes.append("after 14:30")

    return {
        "quality": max(0, q),
        "notes": notes,
        "zone_atr": round(zone_atr, 2) if zone_atr is not None else None,
    }


def locate_actionable_ob(
    candles: List[List[float]],
    ltp: float,
    vwap: float,
    poc: float,
    vah: float,
    val: float,
    flow_side: str,
) -> Dict[str, Any]:
    all_obs = detect_order_blocks(candles, max_blocks=6)
    tail = candles[-OB_RULES["atr_lookback"]:]
    atr = (sum(max(0.0, c[2] - c[3]) for c in tail) / len(tail)) if tail else 0.0

    enriched: List[Dict[str, Any]] = []
    for ob in all_obs:
        dist_pct = compute_ob_distance(ltp, ob)
        in_zone = ob["bot"] <= ltp <= ob["top"]
        on_valid_side = (ltp >= ob["bot"]) if ob["bull"] else (ltp <= ob["top"])
        if in_zone and not ob["invalidated"]:
            status = "IN_ZONE"
        elif not ob["mit"]:
            status = "UNTESTED"
        elif ob["mit"] and not ob["invalidated"] and on_valid_side:
            status = "RETESTED_HELD"
        else:
            status = "MITIGATED"
        age_bars = max(0, len(candles) - 1 - ob["break_idx"])
        qinfo = score_ob_quality(ob, atr, age_bars, ltp, vwap)
        enriched.append({
            **ob,
            "dist_pct": dist_pct,
            "in_zone": in_zone,
            "on_valid_side": on_valid_side,
            "status": status,
            "age_bars": age_bars,
            "zone_atr": qinfo["zone_atr"],
            "quality": qinfo["quality"],
            "quality_notes": qinfo["notes"],
        })

    rank_status = {"IN_ZONE": 0, "UNTESTED": 1, "RETESTED_HELD": 2}

    def pick_best(is_bull: bool, enforce_dist: bool = True) -> Optional[Dict[str, Any]]:
        valid = [
            ob for ob in enriched
            if ob["bull"] == is_bull
            and ob["on_valid_side"]
            and not ob["invalidated"]
            and ob["status"] != "MITIGATED"
            and (not enforce_dist or ob["dist_pct"] is None or ob["dist_pct"] <= OB_RULES["max_dist_pct"])
            and (ob["zone_atr"] is None or ob["zone_atr"] < OB_RULES["max_zone_atr"])
        ]
        valid.sort(key=lambda o: (rank_status.get(o["status"], 9), -o["quality"], o["dist_pct"] if o["dist_pct"] is not None else 999.0))
        return valid[0] if valid else None

    best_bull = pick_best(True, True) or pick_best(True, False)
    best_bear = pick_best(False, True) or pick_best(False, False)

    if flow_side == "BULL":
        primary_ob = best_bull or best_bear or (enriched[0] if enriched else None)
    elif flow_side == "BEAR":
        primary_ob = best_bear or best_bull or (enriched[0] if enriched else None)
    else:
        candidates = [x for x in (best_bull, best_bear) if x is not None]
        candidates.sort(key=lambda o: (rank_status.get(o["status"], 9), -o["quality"]))
        primary_ob = candidates[0] if candidates else (enriched[0] if enriched else None)

    ref_plan = None
    if primary_ob and ltp > 0:
        is_buy = primary_ob["bull"]
        zone_w = max(primary_ob["top"] - primary_ob["bot"], ltp * 0.0015)
        pad = atr * OB_RULES["stop_atr"] if atr > 0 else zone_w * 0.25
        invalidation = round((primary_ob["bot"] - pad) if is_buy else (primary_ob["top"] + pad), 2)
        t1 = round(vah if (is_buy and vah > primary_ob["top"]) else ((primary_ob["top"] + zone_w * 2.0) if is_buy else (val if val < primary_ob["bot"] else (primary_ob["bot"] - zone_w * 2.0))), 2)
        t2 = round((primary_ob["top"] + zone_w * 3.5) if is_buy else (primary_ob["bot"] - zone_w * 3.5), 2)
        ref_plan = {
            "action": "BUY ZONE (Bullish OB)" if is_buy else "SELL ZONE (Bearish OB)",
            "short_action": "BUY OB" if is_buy else "SELL OB",
            "zone_text": f"₹{primary_ob['bot']:,.2f}–₹{primary_ob['top']:,.2f}",
            "bot": primary_ob["bot"],
            "top": primary_ob["top"],
            "mid": primary_ob["mid"],
            "invalidation": invalidation,
            "target1": t1,
            "target2": t2,
            "vwap": vwap,
            "poc": poc,
            "atr": round(atr, 2),
        }

    return {
        "all_obs": enriched[:4],
        "primary_ob": primary_ob,
        "best_bull_ob": best_bull,
        "best_bear_ob": best_bear,
        "reference_plan": ref_plan,
        "atr": round(atr, 2),
    }


# ─────────────────────────────────────────────────────────────────────────────
# 3. 5-Signal Confluence & Composite Scoring (src/engine/flow.js)
# ─────────────────────────────────────────────────────────────────────────────
def _classify_signed(val: Optional[float], band: float = 0.0) -> Optional[int]:
    if val is None or not math.isfinite(val):
        return None
    if abs(val) <= band:
        return 0
    return 1 if val > 0 else -1


def evaluate_confluence(stock: Dict[str, Any]) -> Dict[str, Any]:
    ltp = float(stock["ltp"])
    vwap = float(stock["vwap"])
    poc = float(stock["poc"])
    buy_pct = float(stock["buy_pct"])
    cvd = float(stock["cvd"])
    vol = float(stock["volume"])
    chg_pct = float(stock["chg_pct"])

    def pct_from(lvl: float) -> Optional[float]:
        return ((ltp - lvl) / lvl) * 100.0 if (ltp > 0 and lvl > 0) else None

    checks = []
    vwap_dir = _classify_signed(pct_from(vwap), NEUTRAL_BANDS["price_pct"])
    if vwap_dir is not None:
        checks.append({"key": "vwap", "label": "LTP > VWAP", "dir": vwap_dir, "state": "BULL" if vwap_dir > 0 else ("BEAR" if vwap_dir < 0 else "NEUTRAL")})

    poc_dir = _classify_signed(pct_from(poc), NEUTRAL_BANDS["price_pct"])
    if poc_dir is not None:
        checks.append({"key": "poc", "label": "LTP > POC", "dir": poc_dir, "state": "BULL" if poc_dir > 0 else ("BEAR" if poc_dir < 0 else "NEUTRAL")})

    buy_dir = _classify_signed(buy_pct - 50.0, NEUTRAL_BANDS["buy_pct"])
    if buy_dir is not None:
        checks.append({"key": "buy_pct", "label": "Buy% > 50", "dir": buy_dir, "state": "BULL" if buy_dir > 0 else ("BEAR" if buy_dir < 0 else "NEUTRAL")})

    cvd_band = vol * NEUTRAL_BANDS["cvd_vol_frac"] if vol > 0 else 0.0
    cvd_dir = _classify_signed(cvd, cvd_band)
    if cvd_dir is not None:
        checks.append({"key": "cvd", "label": "CVD > 0", "dir": cvd_dir, "state": "BULL" if cvd_dir > 0 else ("BEAR" if cvd_dir < 0 else "NEUTRAL")})

    flow_dir = _classify_signed(chg_pct, 0.05)
    if flow_dir is not None:
        checks.append({"key": "momentum", "label": "Change > 0%", "dir": flow_dir, "state": "BULL" if flow_dir > 0 else ("BEAR" if flow_dir < 0 else "NEUTRAL")})

    bull = sum(1 for c in checks if c["dir"] > 0)
    bear = sum(1 for c in checks if c["dir"] < 0)
    neutral = len(checks) - bull - bear
    n = len(checks)
    score = bull - bear
    side = "BULL" if score > 0 else ("BEAR" if score < 0 else "FLAT")
    agree = bull if side == "BULL" else (bear if side == "BEAR" else max(bull, bear))
    rupee_flow_cr = round((cvd * ltp) / 1e7, 2)

    return {
        "bull": bull,
        "bear": bear,
        "neutral": neutral,
        "n": n,
        "agree": agree,
        "score": score,
        "side": side,
        "checks": checks,
        "rupee_flow_cr": rupee_flow_cr,
    }


def _p90_abs(values: List[float], floor: float) -> float:
    abs_vals = sorted(abs(v) for v in values if v is not None and math.isfinite(v) and v != 0)
    if not abs_vals:
        return floor
    v = abs_vals[min(len(abs_vals) - 1, int(len(abs_vals) * 0.9))]
    return max(floor, v)


def _clamp01(v: float) -> float:
    return max(0.0, min(1.0, v))


def _ob_proximity_points(ob: Optional[Dict[str, Any]], flow_side: str) -> float:
    if not ob or flow_side not in ("BULL", "BEAR"):
        return 0.0
    want_bull = flow_side == "BULL"
    if ob["bull"] != want_bull:
        return 0.0
    st = ob["status"]
    dist = ob.get("dist_pct")
    if st == "IN_ZONE":
        base = 20.0
    elif st == "RETESTED_HELD" and dist is not None and dist <= 0.5:
        base = 17.0
    elif st == "UNTESTED" and dist is not None and dist <= 0.5:
        base = 15.0
    elif dist is not None and dist <= 1.5:
        base = 10.0
    else:
        base = 5.0
    q_factor = (ob.get("quality", 100) / 100.0)
    return round(base * q_factor, 1)


def _build_stock_analysis(symbol: str, sector: str, raw: Dict[str, Any], include_full_detail: bool = False) -> Optional[Dict[str, Any]]:
    candles = raw["candles"]
    profile = compute_tape_flow_and_profile(candles, bins=32)
    if not profile:
        return None

    ltp = raw["ltp"]
    base = {
        "symbol": raw["symbol"],
        "sector": sector,
        "company_name": raw["company_name"],
        "ltp": ltp,
        "prev_close": raw["prev_close"],
        "chg_pct": raw["chg_pct"],
        "volume": raw["volume"],
        "session_date": raw["session_date"],
        "market_time": raw["market_time"],
        "vwap": profile["vwap"],
        "poc": profile["poc"],
        "vah": profile["vah"],
        "val": profile["val"],
        "cvd": profile["cvd"],
        "buy_pct": profile["buy_pct"],
        "day_high": profile["day_high"],
        "day_low": profile["day_low"],
    }
    conf = evaluate_confluence(base)
    # Use full 120-candle history (~5d 5m bars) for deeper structural OB detection, capped to latest session relevance
    ob_info = locate_actionable_ob(
        raw.get("all_candles") or candles,
        ltp=ltp,
        vwap=profile["vwap"],
        poc=profile["poc"],
        vah=profile["vah"],
        val=profile["val"],
        flow_side=conf["side"],
    )

    # Trailing volatility % for ATR-normalized VWAP impulse
    tail14 = candles[-14:]
    vol_pct = (sum(((c[2] - c[3]) / c[4]) * 100.0 for c in tail14 if c[4] > 0) / len(tail14)) if tail14 else 0.35

    compact_candles = [
        {"t": c[0], "time": _format_ist_time(c[0]), "o": round(c[1], 2), "h": round(c[2], 2), "l": round(c[3], 2), "c": round(c[4], 2), "v": round(c[5])}
        for c in (candles[-48:] if not include_full_detail else candles)
    ]

    return {
        **base,
        **conf,
        "vol_pct": round(vol_pct, 3),
        "atr": ob_info["atr"],
        "primary_ob": ob_info["primary_ob"],
        "best_bull_ob": ob_info["best_bull_ob"],
        "best_bear_ob": ob_info["best_bear_ob"],
        "all_obs": ob_info["all_obs"],
        "reference_plan": ob_info["reference_plan"],
        "ladder": profile["ladder"],
        "vwap_series": profile["vwap_series"][-len(compact_candles):],
        "candles": compact_candles,
    }


def scan_orderblock_universe(sector: str = "ALL", side: str = "ALL", sort_mode: str = "SETUP_SCORE", force: bool = False) -> Dict[str, Any]:
    """Scan the NSE F&O universe and return ranked Order Blocks, Confluence Scores, Alerts, and Sector Flow."""
    now = time.time()
    cached = _universe_cache.get("data")
    if not force and cached and (now - _universe_cache.get("ts", 0.0) < _UNIVERSE_CACHE_TTL):
        raw_items = cached
    else:
        fetched: List[Dict[str, Any]] = []

        def _worker(sym_sec: Tuple[str, str]) -> Optional[Dict[str, Any]]:
            sym, sec = sym_sec
            candle_data = fetch_intraday_candles(sym, interval="5m", range_str="5d")
            if not candle_data:
                return None
            return _build_stock_analysis(sym, sec, candle_data, include_full_detail=False)

        with ThreadPoolExecutor(max_workers=14) as pool:
            futs = [pool.submit(_worker, item) for item in OB_UNIVERSE]
            for f in futs:
                try:
                    res = f.result(timeout=8)
                    if res:
                        fetched.append(res)
                except Exception:
                    pass

        if fetched:
            # Compute P90 normalization distributions across scanned universe
            p90_flow = _p90_abs([s["rupee_flow_cr"] for s in fetched], 1e-6)
            p90_buy = _p90_abs([s["buy_pct"] - 50.0 for s in fetched], SCALE_FLOORS["buy_edge"])

            def _vwap_atr(s: Dict[str, Any]) -> Optional[float]:
                if s["vwap"] <= 0 or s["vol_pct"] <= 0:
                    return None
                d_pct = ((s["ltp"] - s["vwap"]) / s["vwap"]) * 100.0
                return d_pct / s["vol_pct"]

            p90_vwap_atr = _p90_abs([_vwap_atr(s) for s in fetched], SCALE_FLOORS["vwap_atr"])

            for s in fetched:
                d_val = 1 if s["side"] == "BULL" else (-1 if s["side"] == "BEAR" else 0)
                conf_pts = (s["agree"] / max(1, s["n"])) * 40.0
                buy_pts = _clamp01(((s["buy_pct"] - 50.0) * d_val) / p90_buy) * 20.0 if d_val != 0 else 0.0
                cvd_pts = _clamp01((s["rupee_flow_cr"] * d_val) / p90_flow) * 15.0 if d_val != 0 else 0.0
                mom_pts = _clamp01((abs(s["chg_pct"]) / 5.0)) * 10.0 if d_val != 0 else 0.0
                vatr = _vwap_atr(s) or 0.0
                vwap_pts = _clamp01((vatr * d_val) / p90_vwap_atr) * 15.0 if d_val != 0 else 0.0

                strength = round(conf_pts) if d_val == 0 else round(conf_pts + buy_pts + cvd_pts + mom_pts + vwap_pts, 1)
                ob_pts = _ob_proximity_points(s.get("primary_ob"), s["side"])
                price_mom_pts = _clamp01(abs(s["chg_pct"]) / 5.0) * 20.0
                setup_score = round((0.60 * strength) + price_mom_pts + ob_pts, 1)

                s["strength_score"] = min(100.0, strength)
                s["setup_score"] = min(100.0, setup_score)

            _universe_cache["data"] = fetched
            _universe_cache["ts"] = now
            raw_items = fetched
        else:
            raw_items = cached or []

    # Sector aggregation across full universe
    sector_map: Dict[str, Dict[str, Any]] = {}
    for s in raw_items:
        sec = s["sector"]
        cur = sector_map.setdefault(sec, {
            "sector": sec, "flow_cr": 0.0, "sum_chg": 0.0, "count": 0, "bull_count": 0, "bear_count": 0
        })
        cur["flow_cr"] += s["rupee_flow_cr"]
        cur["sum_chg"] += s["chg_pct"]
        cur["count"] += 1
        if s["side"] == "BULL":
            cur["bull_count"] += 1
        elif s["side"] == "BEAR":
            cur["bear_count"] += 1

    sectors = sorted([
        {
            "sector": sec["sector"],
            "flow_cr": round(sec["flow_cr"], 2),
            "avg_chg_pct": round(sec["sum_chg"] / max(1, sec["count"]), 2),
            "count": sec["count"],
            "bull_count": sec["bull_count"],
            "bear_count": sec["bear_count"],
        }
        for sec in sector_map.values()
    ], key=lambda x: x["flow_cr"], reverse=True)

    # Filter by sector and side
    filtered = raw_items
    if sector and sector.upper() != "ALL":
        filtered = [s for s in filtered if s["sector"].lower() == sector.lower()]
    if side and side.upper() in ("BULL", "BEAR"):
        filtered = [s for s in filtered if s["side"] == side.upper()]

    # Sort modes from tredye-noti
    sort_upper = (sort_mode or "SETUP_SCORE").upper()
    if sort_upper == "MAX_GAINS":
        filtered = sorted(filtered, key=lambda x: (abs(x["chg_pct"]), x["strength_score"]), reverse=True)
    elif sort_upper == "STRONGEST_FLOW":
        filtered = sorted(filtered, key=lambda x: (x["agree"], x["strength_score"], abs(x["chg_pct"])), reverse=True)
    else:  # SETUP_SCORE
        filtered = sorted(filtered, key=lambda x: (x["setup_score"], x["strength_score"], abs(x["chg_pct"])), reverse=True)

    # Active Order-Block Reminder Alerts (IN_ZONE or APPROACHING <= 0.65%)
    alerts: List[Dict[str, Any]] = []
    for s in raw_items:
        ob = s.get("primary_ob")
        if not ob or s["agree"] < 3:
            continue
        dist = ob.get("dist_pct")
        if ob["status"] == "IN_ZONE" or (dist is not None and dist <= 0.65):
            priority = "HIGH" if (ob["status"] == "IN_ZONE" and ob["quality"] >= 70) else ("MEDIUM" if dist <= 0.4 else "APPROACHING")
            alerts.append({
                "id": f"{s['symbol']}-{ob['side']}-{ob['bot']}-{ob['top']}",
                "symbol": s["symbol"],
                "sector": s["sector"],
                "ltp": s["ltp"],
                "chg_pct": s["chg_pct"],
                "side": s["side"],
                "agree": s["agree"],
                "n": s["n"],
                "strength_score": s["strength_score"],
                "setup_score": s["setup_score"],
                "ob_status": ob["status"],
                "dist_pct": dist,
                "zone_text": f"₹{ob['bot']:,.2f}–₹{ob['top']:,.2f}",
                "quality": ob["quality"],
                "quality_notes": ob["quality_notes"],
                "priority": priority,
                "reference_plan": s.get("reference_plan"),
            })

    alerts.sort(key=lambda a: (0 if a["ob_status"] == "IN_ZONE" else 1, -a["setup_score"]))

    bull_all = [s for s in raw_items if s["side"] == "BULL"]
    bear_all = [s for s in raw_items if s["side"] == "BEAR"]
    in_zone_count = sum(1 for s in raw_items if s.get("primary_ob") and s["primary_ob"]["status"] == "IN_ZONE")
    session_date = raw_items[0]["session_date"] if raw_items else ""

    return {
        "stocks": filtered,
        "alerts": alerts,
        "sectors": sectors,
        "meta": {
            "total_scanned": len(raw_items),
            "bull_count": len(bull_all),
            "bear_count": len(bear_all),
            "flat_count": len(raw_items) - len(bull_all) - len(bear_all),
            "in_zone_count": in_zone_count,
            "session_date": session_date,
            "updated_at": int(time.time() * 1000),
            "engine": "tredye-noti Order Block & Flow",
        },
    }


def analyze_single_symbol_orderblocks(symbol: str) -> Optional[Dict[str, Any]]:
    """Run full tredye-noti Order-Block & Tape Flow inspection on any arbitrary NSE symbol."""
    clean = symbol.replace("^", "").replace(".NS", "").replace(".BO", "").upper()
    sector = next((sec for sym, sec in OB_UNIVERSE if sym == clean or _DISPLAY_ALIAS.get(sym) == clean), "NSE Equity")
    raw = fetch_intraday_candles(clean, interval="5m", range_str="5d")
    if not raw:
        return None
    item = _build_stock_analysis(clean, sector, raw, include_full_detail=True)
    if not item:
        return None
    d_val = 1 if item["side"] == "BULL" else (-1 if item["side"] == "BEAR" else 0)
    conf_pts = (item["agree"] / max(1, item["n"])) * 40.0
    buy_pts = _clamp01(((item["buy_pct"] - 50.0) * d_val) / 15.0) * 20.0 if d_val != 0 else 0.0
    mom_pts = _clamp01(abs(item["chg_pct"]) / 5.0) * 15.0 if d_val != 0 else 0.0
    strength = round(min(100.0, conf_pts + buy_pts + mom_pts + (15.0 if d_val != 0 else 0.0)), 1)
    ob_pts = _ob_proximity_points(item.get("primary_ob"), item["side"])
    setup_score = round(min(100.0, 0.60 * strength + _clamp01(abs(item["chg_pct"]) / 5.0) * 20.0 + ob_pts), 1)
    item["strength_score"] = strength
    item["setup_score"] = setup_score
    return item

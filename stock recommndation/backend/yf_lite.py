"""
Lightweight pure-requests + pandas drop-in fallback for yfinance.
Used in serverless environments (e.g. Vercel) to avoid heavyweight binary
dependencies (curl_cffi, lxml, protobuf, websockets) while preserving
Ticker / Tickers / download / fast_info / history / info APIs.
"""
import time
import threading
from types import SimpleNamespace
from typing import Any, Dict, List, Optional

import pandas as pd
import requests

_thread_local = threading.local()

_PERIOD_TO_RANGE = {
    "1d": "1d",
    "5d": "5d",
    "1mo": "1mo",
    "3mo": "3mo",
    "6mo": "6mo",
    "1y": "1y",
    "2y": "2y",
    "5y": "5y",
    "10y": "10y",
    "ytd": "ytd",
    "max": "max",
}


def _sess() -> requests.Session:
    s = getattr(_thread_local, "session", None)
    if s is None:
        s = requests.Session()
        s.headers.update({
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
            "Accept": "application/json",
        })
        _thread_local.session = s
    return s


def set_tz_cache_location(*args: Any, **kwargs: Any) -> None:
    """Compatibility no-op for yfinance.set_tz_cache_location."""
    return None


def _fetch_chart_payload(symbol: str, period: str = "1y", interval: str = "1d") -> Optional[Dict[str, Any]]:
    rng = _PERIOD_TO_RANGE.get(str(period).lower(), "1y")
    url = (
        f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}"
        f"?interval={interval}&range={rng}&_t={int(time.time() * 1000)}"
    )
    try:
        resp = _sess().get(url, timeout=8)
        if resp.status_code != 200:
            return None
        data = resp.json()
        res = (data.get("chart") or {}).get("result") or []
        return res[0] if res else None
    except Exception:
        return None


def _payload_to_df(res: Optional[Dict[str, Any]]) -> pd.DataFrame:
    if not res:
        return pd.DataFrame()
    timestamps = res.get("timestamp") or []
    quote = ((res.get("indicators") or {}).get("quote") or [{}])[0]
    opens = quote.get("open") or []
    highs = quote.get("high") or []
    lows = quote.get("low") or []
    closes = quote.get("close") or []
    vols = quote.get("volume") or []

    rows: List[Dict[str, Any]] = []
    idx: List[pd.Timestamp] = []
    for i, ts in enumerate(timestamps):
        if i >= len(closes):
            break
        o = opens[i] if i < len(opens) else None
        h = highs[i] if i < len(highs) else None
        l = lows[i] if i < len(lows) else None
        c = closes[i] if i < len(closes) else None
        v = vols[i] if i < len(vols) and vols[i] is not None else 0
        if c is None:
            continue
        c_val = float(c)
        idx.append(pd.to_datetime(int(ts), unit="s", utc=True))
        rows.append({
            "Open": float(o) if o is not None else c_val,
            "High": float(h) if h is not None else c_val,
            "Low": float(l) if l is not None else c_val,
            "Close": c_val,
            "Volume": int(v),
        })

    if not rows:
        return pd.DataFrame()
    return pd.DataFrame(rows, index=pd.DatetimeIndex(idx, name="Date"))


class Ticker:
    def __init__(self, symbol: str):
        self.ticker = str(symbol).strip()
        self._chart_meta: Optional[Dict[str, Any]] = None
        self._info_cache: Optional[Dict[str, Any]] = None

    def _ensure_meta(self) -> Dict[str, Any]:
        if self._chart_meta is None:
            res = _fetch_chart_payload(self.ticker, period="5d", interval="1d")
            self._chart_meta = (res.get("meta") or {}) if res else {}
        return self._chart_meta

    def history(self, period: str = "1y", interval: str = "1d", **kwargs: Any) -> pd.DataFrame:
        res = _fetch_chart_payload(self.ticker, period=period, interval=interval)
        if res and res.get("meta"):
            self._chart_meta = res["meta"]
        return _payload_to_df(res)

    @property
    def fast_info(self) -> SimpleNamespace:
        meta = self._ensure_meta()
        price = float(meta.get("regularMarketPrice") or 0.0)
        prev_close = float(meta.get("chartPreviousClose") or meta.get("previousClose") or price or 0.0)
        vol = int(meta.get("regularMarketVolume") or 0)
        return SimpleNamespace(
            last_price=price,
            previous_close=prev_close,
            last_volume=vol,
            year_high=float(meta.get("fiftyTwoWeekHigh") or 0.0),
            year_low=float(meta.get("fiftyTwoWeekLow") or 0.0),
        )

    @property
    def info(self) -> Dict[str, Any]:
        if self._info_cache is not None:
            return self._info_cache
        meta = self._ensure_meta()
        out: Dict[str, Any] = {}
        if meta.get("shortName"):
            out["shortName"] = meta["shortName"]
        if meta.get("regularMarketPrice"):
            out["currentPrice"] = float(meta["regularMarketPrice"])
        try:
            url = (
                f"https://query1.finance.yahoo.com/v10/finance/quoteSummary/{self.ticker}"
                "?modules=summaryDetail,defaultKeyStatistics,financialData,assetProfile,price"
            )
            resp = _sess().get(url, timeout=5)
            if resp.status_code == 200:
                res = ((resp.json().get("quoteSummary") or {}).get("result") or [None])[0] or {}
                sd = res.get("summaryDetail") or {}
                fd = res.get("financialData") or {}
                ks = res.get("defaultKeyStatistics") or {}
                ap = res.get("assetProfile") or {}
                pr = res.get("price") or {}

                def _num(block: Dict[str, Any], key: str) -> Optional[float]:
                    val = block.get(key)
                    if isinstance(val, dict):
                        val = val.get("raw")
                    return float(val) if val is not None else None

                out.update({
                    "shortName": pr.get("shortName") or out.get("shortName"),
                    "sector": ap.get("sector"),
                    "marketCap": _num(pr, "marketCap") or _num(sd, "marketCap"),
                    "trailingPE": _num(sd, "trailingPE"),
                    "forwardPE": _num(sd, "forwardPE") or _num(ks, "forwardPE"),
                    "returnOnEquity": _num(fd, "returnOnEquity"),
                    "debtToEquity": _num(fd, "debtToEquity"),
                    "earningsGrowth": _num(fd, "earningsGrowth"),
                    "profitMargins": _num(fd, "profitMargins") or _num(ks, "profitMargins"),
                    "targetHighPrice": _num(fd, "targetHighPrice"),
                    "targetLowPrice": _num(fd, "targetLowPrice"),
                    "targetMeanPrice": _num(fd, "targetMeanPrice"),
                    "targetMedianPrice": _num(fd, "targetMedianPrice"),
                })
        except Exception:
            pass
        self._info_cache = {k: v for k, v in out.items() if v is not None}
        return self._info_cache

    @property
    def recommendations(self) -> None:
        return None

    @property
    def financials(self) -> None:
        return None


class Tickers:
    def __init__(self, symbols: str):
        syms = [s.strip() for s in str(symbols).replace(",", " ").split() if s.strip()]
        self.tickers: Dict[str, Ticker] = {s: Ticker(s) for s in syms}


def download(tickers: str, period: str = "6mo", interval: str = "1d", progress: bool = False, **kwargs: Any) -> pd.DataFrame:
    sym = str(tickers).strip().split()[0] if tickers else ""
    if not sym:
        return pd.DataFrame()
    return Ticker(sym).history(period=period, interval=interval)

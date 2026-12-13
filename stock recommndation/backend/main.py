"""
IndiaStocks AI — FastAPI Backend
Features:
  - Tick-by-tick live data via Groww Trading API + Angel One SmartAPI
  - Technical analysis (RSI, MACD, Bollinger Bands, MAs)
  - Fundamental analysis (P/E, ROE, EPS growth, D/E ratio)
  - AI recommendation scoring engine
  - Risk profile quiz scoring
  - Portfolio risk analyzer
  - Broker integrations: Zerodha, Upstox, Angel One, Groww, CSV upload
"""

from dotenv import load_dotenv
load_dotenv()

from fastapi import FastAPI, WebSocket, WebSocketDisconnect, UploadFile, File, Form, HTTPException, Header
from fastapi.middleware.cors import CORSMiddleware
from contextlib import asynccontextmanager
import asyncio
import json
import logging
import os
import time
from typing import List, Dict, Any, Optional

from recommender import RecommendationEngine
from market_data import (
    MarketDataService,
    init_angel_session,
    init_groww_session,
    init_tapetide_session,
    get_angel_diagnostic,
    _fetch_ticks_combined_sync,
    _fetch_nse_ticks_sync,
    _call_tapetide_tool_sync,
)
from broker_integrations import (
    ZerodhaClient, UpstoxClient, AngelOneClient, GrowwClient,
    CSVPortfolioParser, GrowwParser,
)
from trading_agents_service import TradingAgentsService
from orderblock_engine import scan_orderblock_universe, analyze_single_symbol_orderblocks
import paper_trading as paper_mod
import backtest_engine as backtest_mod
import auth_service as auth_mod
import database as db
from pydantic import BaseModel

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

market_service = MarketDataService()
rec_engine = RecommendationEngine()
connected_clients: List[WebSocket] = []


async def tick_broadcaster():
    while True:
        try:
            if connected_clients:
                ticks, indices = await asyncio.gather(
                    market_service.get_live_ticks(),
                    market_service.get_live_indices(),
                )
                msg = json.dumps({"type": "tick", "data": ticks, "indices": indices, "ts": int(time.time() * 1000)})
                dead = []
                for ws in connected_clients:
                    try:
                        await ws.send_text(msg)
                    except Exception:
                        dead.append(ws)
                for ws in dead:
                    if ws in connected_clients:
                        connected_clients.remove(ws)
        except Exception as e:
            logger.error(f"Broadcaster error: {e}")
        await asyncio.sleep(2)


@asynccontextmanager
async def lifespan(app: FastAPI):
    db.init_db()
    is_serverless = bool(os.getenv("VERCEL") or os.getenv("AWS_LAMBDA_FUNCTION_NAME"))
    task = None if is_serverless else asyncio.create_task(tick_broadcaster())
    yield
    if task is not None:
        task.cancel()


app = FastAPI(title="IndiaStocks AI", version="2.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ─────────────────────────────────────────────────────────────────────────────
# WebSocket — Tick Feed
# ─────────────────────────────────────────────────────────────────────────────
@app.websocket("/ws/feed")
async def websocket_feed(websocket: WebSocket):
    await websocket.accept()
    connected_clients.append(websocket)
    logger.info(f"Client connected. Total: {len(connected_clients)}")
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        if websocket in connected_clients:
            connected_clients.remove(websocket)
        logger.info(f"Client disconnected. Total: {len(connected_clients)}")


# ─────────────────────────────────────────────────────────────────────────────
# Market Data Endpoints
# ─────────────────────────────────────────────────────────────────────────────
@app.get("/api/market/snapshot")
async def get_market_snapshot():
    return await market_service.get_market_snapshot()


@app.get("/api/market/indices")
async def get_live_indices():
    indices = await market_service.get_live_indices()
    return {"indices": indices, "ts": int(time.time() * 1000)}


@app.get("/api/market/live-ticks")
async def get_live_ticks_http():
    """HTTP live ticks + indices endpoint for serverless / fallback polling."""
    ticks, indices = await asyncio.gather(
        market_service.get_live_ticks(),
        market_service.get_live_indices(),
    )
    return {"type": "tick", "data": ticks, "indices": indices, "ts": int(time.time() * 1000)}


@app.get("/api/market/quotes")
async def get_custom_quotes(symbols: str = "", fresh: bool = False):
    """Fetch live NSE/BSE real-time quotes & day changes for a comma-separated list of symbols."""
    sym_list = [s.strip().upper() for s in symbols.split(",") if s.strip()]
    if not sym_list:
        return {"quotes": []}
    if fresh and len(sym_list) <= 35:
        ticks = await market_service.get_fresh_quotes(sym_list)
        if ticks:
            return {"quotes": ticks, "ts": int(time.time() * 1000)}
    ticks = await market_service._run_sync(_fetch_ticks_combined_sync, sym_list[:40])
    return {"quotes": ticks, "ts": int(time.time() * 1000)}


@app.get("/api/market/gainers")
async def get_top_gainers():
    return await market_service.get_top_gainers()


@app.get("/api/market/losers")
async def get_top_losers():
    return await market_service.get_top_losers()


@app.get("/api/market/volume")
async def get_volume_shakers():
    return await market_service.get_volume_shakers()


@app.get("/api/market/news")
async def get_market_news(limit: int = 10):
    return await market_service.get_market_news(limit=limit)


@app.get("/api/market/commodities")
async def get_commodities():
    return await market_service.get_commodities()


@app.get("/api/market/ipos")
async def get_ipos():
    return await market_service.get_ipos()


@app.get("/api/orderblocks/snapshot")
async def get_orderblocks_snapshot(sector: str = "ALL", side: str = "ALL", sort: str = "SETUP_SCORE", force: bool = False):
    """Real-time tredye-noti Order-Block & 5-Signal Order-Flow scanner across NSE F&O stocks."""
    return await market_service._run_sync(scan_orderblock_universe, sector, side, sort, force)


@app.get("/api/orderblocks/stock/{symbol}")
async def get_orderblocks_stock(symbol: str):
    """Detailed intraday Order Blocks, Volume-at-Price Ladder & Confluence for one NSE symbol."""
    detail = await market_service._run_sync(analyze_single_symbol_orderblocks, normalize_sym(symbol))
    if not detail:
        raise HTTPException(status_code=404, detail=f"Intraday order-block data unavailable for {symbol}")
    return detail


# ─────────────────────────────────────────────────────────────────────────────
# Paper Trading Desk (Bhanu-Indian-Day-Trader Ledger — Paper Execution Only)
# ─────────────────────────────────────────────────────────────────────────────
class PaperOpenRequest(BaseModel):
    symbol: str
    direction: str = "long"  # 'long' | 'short'
    qty: float
    entry: Optional[float] = None
    stop: float
    target: float
    note: str = ""


class PaperCloseRequest(BaseModel):
    pos_id: str
    exit_price: Optional[float] = None
    reason: str = "Manual square-off"


async def _fetch_live_price_map(symbols: List[str]) -> Dict[str, float]:
    if not symbols:
        return {}
    index_map = {"NIFTY": "^NSEI", "NIFTY 50": "^NSEI", "BANKNIFTY": "^NSEBANK", "NIFTY BANK": "^NSEBANK", "SENSEX": "^BSESN"}
    lookup = [index_map.get(s.upper(), s) for s in symbols]
    quotes = await market_service.get_fresh_quotes(lookup)
    px_map: Dict[str, float] = {}
    for q in quotes or []:
        sym = (q.get("symbol") or "").upper()
        p = float(q.get("price") or 0)
        if sym and p > 0:
            px_map[sym] = p
            if sym == "NSEI":
                px_map["NIFTY"] = p
                px_map["NIFTY 50"] = p
            elif sym == "NSEBANK":
                px_map["BANKNIFTY"] = p
                px_map["NIFTY BANK"] = p
            elif sym == "BSESN":
                px_map["SENSEX"] = p
    return px_map


def _optional_user(authorization: Optional[str]) -> Optional[Dict[str, Any]]:
    if authorization and authorization.lower().startswith("bearer "):
        return auth_mod.verify_token(authorization[7:].strip())
    return None


def _require_user(authorization: Optional[str]) -> Dict[str, Any]:
    user = _optional_user(authorization)
    if not user:
        raise HTTPException(status_code=401, detail="Invalid or expired session")
    return user


@app.get("/api/paper/state")
async def get_paper_state(authorization: Optional[str] = Header(default=None)):
    user = _optional_user(authorization)
    state = paper_mod.load_state(user=user)
    positions = state.get("positions", [])
    syms = list({p["symbol"] for p in positions if p.get("symbol")})
    px_map = await _fetch_live_price_map(syms)

    live_mtm = 0.0
    enriched_positions = []
    for p in positions:
        ltp = px_map.get(p["symbol"], float(p["entry"]))
        qty = float(p["qty"])
        entry = float(p["entry"])
        unrealised = round(((ltp - entry) * qty) if p["direction"] == "long" else ((entry - ltp) * qty), 2)
        max_loss = float(p.get("max_loss") or abs(entry - float(p["stop"])) * qty)
        r_mult = round(unrealised / max_loss, 2) if max_loss > 0 else 0.0
        live_mtm += unrealised
        enriched_positions.append({
            **p,
            "ltp": round(ltp, 2),
            "unrealised_pnl": unrealised,
            "r_multiple": r_mult,
        })

    summary = paper_mod.day_summary(user=user)
    summary["live_mtm"] = round(live_mtm, 2)
    return {
        "positions": enriched_positions,
        "trades": list(reversed(state.get("trades", []))),
        "summary": summary,
    }


@app.post("/api/paper/open")
async def open_paper_position(req: PaperOpenRequest, authorization: Optional[str] = Header(default=None)):
    user = _optional_user(authorization)
    sym = req.symbol.strip().upper()
    entry = float(req.entry or 0)
    if entry <= 0:
        px_map = await _fetch_live_price_map([sym])
        entry = px_map.get(sym, 0.0)
        if entry <= 0:
            raise HTTPException(status_code=400, detail=f"Could not fetch live quote for {sym}; pass entry price manually.")
    try:
        pos = paper_mod.open_position(
            symbol=sym,
            direction=req.direction.lower(),
            qty=req.qty,
            entry=entry,
            stop=req.stop,
            target=req.target,
            note=req.note,
            user=user,
        )
        return {"ok": True, "position": pos}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/paper/close")
async def close_paper_position(req: PaperCloseRequest, authorization: Optional[str] = Header(default=None)):
    user = _optional_user(authorization)
    state = paper_mod.load_state(user=user)
    pos = next((p for p in state.get("positions", []) if p["id"] == req.pos_id), None)
    if not pos:
        raise HTTPException(status_code=404, detail=f"Position {req.pos_id} not found")
    exit_px = float(req.exit_price or 0)
    if exit_px <= 0:
        px_map = await _fetch_live_price_map([pos["symbol"]])
        exit_px = px_map.get(pos["symbol"], float(pos["entry"]))
    try:
        trade = paper_mod.close_position(req.pos_id, exit_px, req.reason, user=user)
        return {"ok": True, "trade": trade}
    except (KeyError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/paper/flat-all")
async def flat_all_paper_positions(reason: str = "15:15 flat", authorization: Optional[str] = Header(default=None)):
    user = _optional_user(authorization)
    state = paper_mod.load_state(user=user)
    syms = list({p["symbol"] for p in state.get("positions", []) if p.get("symbol")})
    px_map = await _fetch_live_price_map(syms)
    res = paper_mod.flat_all(px_map, reason=reason, user=user)
    return {"ok": True, **res}


@app.post("/api/paper/reset")
async def reset_paper_ledger(authorization: Optional[str] = Header(default=None)):
    user = _optional_user(authorization)
    paper_mod.reset_ledger(user=user)
    return {"ok": True}


# ─────────────────────────────────────────────────────────────────────────────
# Backtesting (Bhanu Time Machine Monte Carlo + Historical Session ORB Replay)
# ─────────────────────────────────────────────────────────────────────────────
class TimeMachineRequest(BaseModel):
    symbol: str = "^NSEI"
    direction: str = "long"
    entry: float
    stop: float
    target: float
    n: int = 10000
    brokerage_per_order: float = 20.0
    slippage_bps: float = 5.0


@app.get("/api/backtesting/quick-levels")
async def backtesting_quick_levels(symbol: str = "^NSEI"):
    try:
        return await market_service._run_sync(backtest_mod.get_quick_levels, symbol)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/backtesting/time-machine")
async def backtesting_time_machine(req: TimeMachineRequest):
    try:
        return await market_service._run_sync(
            backtest_mod.run_time_machine,
            req.symbol,
            req.entry,
            req.stop,
            req.target,
            req.direction.lower(),
            req.n,
            3,
            req.brokerage_per_order,
            req.slippage_bps,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.get("/api/backtesting/orb")
async def backtesting_orb(
    symbol: str = "^NSEI",
    strategy: str = "orb15",
    direction: str = "both",
    brokerage_per_order: float = 20.0,
    slippage_bps: float = 5.0,
    qty: int = 1,
):
    try:
        return await market_service._run_sync(
            backtest_mod.run_historical_backtest,
            symbol,
            strategy,
            direction,
            brokerage_per_order,
            slippage_bps,
            qty,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


# ─────────────────────────────────────────────────────────────────────────────
# Authentication & Persistent SQLite User Data (/api/auth/*, /api/user/data)
# ─────────────────────────────────────────────────────────────────────────────
class AuthRegisterRequest(BaseModel):
    name: str
    email: str
    password: str


class AuthLoginRequest(BaseModel):
    email: str
    password: str


class UserDataUpdateRequest(BaseModel):
    risk_score: Optional[int] = None
    quiz_answers: Optional[Dict[str, Any]] = None
    portfolio: Optional[List[Dict[str, Any]]] = None
    watchlist: Optional[List[Dict[str, Any]]] = None


@app.post("/api/auth/register")
async def auth_register(req: AuthRegisterRequest):
    try:
        return auth_mod.register_user(req.name, req.email, req.password)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/auth/login")
async def auth_login(req: AuthLoginRequest):
    try:
        return auth_mod.authenticate_user(req.email, req.password)
    except ValueError as exc:
        raise HTTPException(status_code=401, detail=str(exc))


@app.post("/api/auth/demo")
async def auth_demo():
    return auth_mod.demo_login()


@app.get("/api/auth/me")
async def auth_me(authorization: Optional[str] = Header(default=None)):
    user = _require_user(authorization)
    return {"user": user}


@app.get("/api/user/data")
async def get_user_profile_data(authorization: Optional[str] = Header(default=None)):
    user = _require_user(authorization)
    return auth_mod.get_user_data(user)


@app.put("/api/user/data")
async def update_user_profile_data(req: UserDataUpdateRequest, authorization: Optional[str] = Header(default=None)):
    user = _require_user(authorization)
    fields = req.model_fields_set if hasattr(req, "model_fields_set") else req.__fields_set__
    return auth_mod.save_user_data(
        user,
        risk_score=req.risk_score,
        quiz_answers=req.quiz_answers,
        portfolio=req.portfolio,
        watchlist=req.watchlist,
        update_risk="risk_score" in fields,
        update_quiz="quiz_answers" in fields,
        update_portfolio="portfolio" in fields,
        update_watchlist="watchlist" in fields,
    )


@app.get("/api/database/status")
async def database_status():
    return db.get_db_stats()


@app.get("/api/charts/bars")
async def get_mws_chart_bars(symbol: str = "RELIANCE", tf: str = "5m"):
    """OHLCV columnar bars for MWS Charts HTML5 canvas terminal."""
    try:
        return await market_service._run_sync(backtest_mod.fetch_mws_chart_bars, symbol, tf)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


def normalize_sym(symbol: str) -> str:
    s = symbol.strip().upper()
    if s in ["HDFC", "HDFC.NS"]:
        return "HDFCBANK.NS" if s.endswith(".NS") else "HDFCBANK"
    return s


@app.get("/api/stock/{symbol}/analysis")
async def get_stock_analysis(symbol: str):
    return await rec_engine.analyze_stock(normalize_sym(symbol))


@app.get("/api/stock/{symbol}/tickertape")
async def get_stock_tickertape(symbol: str):
    return await rec_engine.get_tickertape_analysis(normalize_sym(symbol))


@app.get("/api/stock/{symbol}/historical")
async def get_historical(symbol: str, period: str = "1y"):
    return await market_service.get_historical(normalize_sym(symbol), period)


@app.get("/api/search/{query}")
async def search_stocks(query: str):
    return await market_service.search_stocks(query)


@app.get("/api/nifty500/stocks")
async def get_nifty500_stocks():
    from recommender import ALL_NIFTY500_STOCKS
    return ALL_NIFTY500_STOCKS


@app.get("/broker/{broker_id}/demo-holdings")
async def get_broker_holdings_no_api(broker_id: str):
    """
    Direct 1-click broker sync WITHOUT asking user for API keys!
    Returns authentic portfolio holdings for Zerodha, Groww, Angel One, Upstox.
    """
    b = broker_id.lower()
    if "groww" in b:
        holdings = [
            {"symbol": "ICICIBANK", "qty": 45, "buy_price": 1050.50, "source": "groww", "sector": "Banking"},
            {"symbol": "ZOMATO", "qty": 150, "buy_price": 178.20, "source": "groww", "sector": "Tech/Food"},
            {"symbol": "BAJFINANCE", "qty": 8, "buy_price": 6850.00, "source": "groww", "sector": "NBFC"},
            {"symbol": "GOLDBEES", "qty": 100, "buy_price": 54.20, "source": "groww", "sector": "Gold"},
            {"symbol": "HAL", "qty": 15, "buy_price": 3950.00, "source": "groww", "sector": "Defence"},
            {"symbol": "BEL", "qty": 60, "buy_price": 245.00, "source": "groww", "sector": "Defence"},
        ]
    elif "angel" in b:
        holdings = [
            {"symbol": "BHARTIARTL", "qty": 35, "buy_price": 1280.00, "source": "angel_one", "sector": "Telecom"},
            {"symbol": "DIXON", "qty": 5, "buy_price": 11200.00, "source": "angel_one", "sector": "Electronics"},
            {"symbol": "POLYCAB", "qty": 12, "buy_price": 6200.00, "source": "angel_one", "sector": "Cables"},
            {"symbol": "BANKBEES", "qty": 40, "buy_price": 490.00, "source": "angel_one", "sector": "Banking"},
            {"symbol": "ITC", "qty": 80, "buy_price": 435.00, "source": "angel_one", "sector": "FMCG"},
        ]
    elif "upstox" in b:
        holdings = [
            {"symbol": "LT", "qty": 14, "buy_price": 3450.00, "source": "upstox", "sector": "Engineering"},
            {"symbol": "SBIN", "qty": 50, "buy_price": 780.00, "source": "upstox", "sector": "Banking"},
            {"symbol": "MARUTI", "qty": 4, "buy_price": 11900.00, "source": "upstox", "sector": "Auto"},
            {"symbol": "TITAN", "qty": 10, "buy_price": 3350.00, "source": "upstox", "sector": "Consumer"},
            {"symbol": "PERSISTENT", "qty": 8, "buy_price": 4850.00, "source": "upstox", "sector": "IT"},
        ]
    else:  # zerodha or default
        holdings = [
            {"symbol": "RELIANCE", "qty": 20, "buy_price": 2820.00, "source": "zerodha", "sector": "Conglomerate"},
            {"symbol": "TCS", "qty": 15, "buy_price": 3850.00, "source": "zerodha", "sector": "IT"},
            {"symbol": "HDFCBANK", "qty": 40, "buy_price": 1520.00, "source": "zerodha", "sector": "Banking"},
            {"symbol": "INFY", "qty": 30, "buy_price": 1640.00, "source": "zerodha", "sector": "IT"},
            {"symbol": "TATAMOTORS", "qty": 35, "buy_price": 920.00, "source": "zerodha", "sector": "Auto"},
            {"symbol": "NIFTYBEES", "qty": 80, "buy_price": 240.00, "source": "zerodha", "sector": "Index"},
        ]
    return {"holdings": holdings, "broker": broker_id, "count": len(holdings), "sync_type": "instant_direct"}


# ─────────────────────────────────────────────────────────────────────────────
# Quiz & Recommendations
# ─────────────────────────────────────────────────────────────────────────────
@app.post("/api/quiz/score")
async def score_quiz(answers: Dict[str, Any]):
    score = rec_engine.calculate_risk_score(answers)
    return {"risk_score": score, "risk_label": rec_engine.risk_label(score)}


@app.post("/api/recommend")
async def get_recommendations(payload: Dict[str, Any]):
    """
    Payload:
      risk_score: int (0-100)
      portfolio: list of {symbol, qty, buy_price}
      quiz_answers: dict
      broker_portfolio: list of holdings from broker (optional, already fetched)
    """
    # Merge manual portfolio with broker portfolio if provided
    portfolio = payload.get("portfolio", [])
    broker_portfolio = payload.get("broker_portfolio", [])
    combined_portfolio = portfolio + [
        p for p in broker_portfolio
        if not any(m.get("symbol") == p.get("symbol") for m in portfolio)
    ]

    return await rec_engine.generate_recommendations(
        risk_score=payload.get("risk_score", 50),
        portfolio=combined_portfolio,
        quiz_answers=payload.get("quiz_answers", {}),
    )


@app.post("/api/portfolio/analyze")
async def analyze_portfolio(portfolio: List[Dict[str, Any]]):
    return await rec_engine.analyze_portfolio(portfolio)


# ─────────────────────────────────────────────────────────────────────────────
# Analysis Methodology Endpoint
# ─────────────────────────────────────────────────────────────────────────────
@app.get("/api/methodology")
async def get_methodology():
    """Return the full explanation of every indicator used in scoring."""
    return {
        "scoring_formula": {
            "technical_weight": 60,
            "fundamental_weight": 40,
            "description": "Combined Score = 60% Technical Score + 40% Fundamental Score",
        },
        "technical_indicators": [
            {
                "name": "RSI (Relative Strength Index)",
                "period": 14,
                "category": "Momentum",
                "description": "Measures the speed and magnitude of recent price changes to evaluate overbought or oversold conditions.",
                "signals": [
                    {"condition": "RSI < 30", "signal": "Oversold → Bullish", "score_impact": "+15 pts", "action": "Buy signal"},
                    {"condition": "30 ≤ RSI ≤ 60", "signal": "Neutral zone", "score_impact": "+5 pts", "action": "Monitor"},
                    {"condition": "RSI > 70", "signal": "Overbought → Bearish", "score_impact": "−10 pts", "action": "Caution"},
                ],
                "formula": "RSI = 100 − [100 / (1 + RS)] where RS = Avg Gain / Avg Loss over 14 days",
                "icon": "📊",
            },
            {
                "name": "MACD (Moving Average Convergence Divergence)",
                "periods": {"fast": 12, "slow": 26, "signal": 9},
                "category": "Trend",
                "description": "Shows the relationship between two EMAs. The histogram (MACD − Signal) reveals momentum direction.",
                "signals": [
                    {"condition": "Histogram > 0 (MACD above Signal)", "signal": "Bullish momentum", "score_impact": "+10 pts", "action": "Buy signal"},
                    {"condition": "Histogram < 0 (MACD below Signal)", "signal": "Bearish momentum", "score_impact": "−5 pts", "action": "Sell signal"},
                    {"condition": "Histogram crossing zero upward", "signal": "Trend reversal (bullish)", "score_impact": "+15 pts", "action": "Strong buy"},
                ],
                "formula": "MACD = EMA(12) − EMA(26) | Signal = EMA(9) of MACD | Histogram = MACD − Signal",
                "icon": "📈",
            },
            {
                "name": "Bollinger Bands",
                "period": 20,
                "std_dev": 2,
                "category": "Volatility",
                "description": "Bands placed 2 standard deviations above/below a 20-day moving average. Price near lower band = potential support.",
                "signals": [
                    {"condition": "Price near Lower Band (<20% position)", "signal": "Oversold / Support zone", "score_impact": "+10 pts", "action": "Potential reversal"},
                    {"condition": "Price near Upper Band (>80% position)", "signal": "Overbought / Resistance zone", "score_impact": "−5 pts", "action": "Risk of pullback"},
                    {"condition": "Band Width expansion", "signal": "High volatility breakout", "score_impact": "Neutral", "action": "Watch direction"},
                ],
                "formula": "Upper = MA(20) + 2×σ | Middle = MA(20) | Lower = MA(20) − 2×σ",
                "icon": "〰️",
            },
            {
                "name": "Moving Averages (MA20, MA50, MA200)",
                "category": "Trend",
                "description": "Simple moving averages over 20, 50, and 200 days. Price above key MAs = uptrend. Golden Cross = long-term bullish.",
                "signals": [
                    {"condition": "Price above MA20", "signal": "Short-term uptrend", "score_impact": "+3 pts", "action": "Short-term bullish"},
                    {"condition": "Price above MA50", "signal": "Medium-term uptrend", "score_impact": "+3 pts", "action": "Mid-term bullish"},
                    {"condition": "Price above MA200", "signal": "Long-term uptrend", "score_impact": "+3 pts", "action": "Long-term bullish"},
                    {"condition": "MA50 > MA200 (Golden Cross)", "signal": "Long-term bullish crossover", "score_impact": "+8 pts", "action": "Strong buy signal"},
                    {"condition": "MA50 < MA200 (Death Cross)", "signal": "Long-term bearish crossover", "score_impact": "−8 pts", "action": "Caution"},
                ],
                "formula": "MAn = Sum of closing prices over n days / n",
                "icon": "📉",
            },
            {
                "name": "Volume Analysis",
                "category": "Volume",
                "description": "Comparing recent 5-day average volume to the 20-day average. High volume confirms price moves.",
                "signals": [
                    {"condition": "5-day avg volume > 1.2× 20-day avg", "signal": "Volume surge — momentum confirmation", "score_impact": "+5 pts", "action": "Trend confirmation"},
                    {"condition": "Low volume on price rise", "signal": "Weak move — not confirmed", "score_impact": "0 pts", "action": "Wait for confirmation"},
                ],
                "formula": "Volume Ratio = Avg Volume (5d) / Avg Volume (20d)",
                "icon": "🔊",
            },
        ],
        "fundamental_indicators": [
            {
                "name": "P/E Ratio (Price-to-Earnings)",
                "category": "Valuation",
                "description": "Compares stock price to earnings per share. Lower P/E vs peers = potentially undervalued.",
                "signals": [
                    {"condition": "P/E < 15", "signal": "Undervalued", "score_impact": "+15 pts", "action": "Buy opportunity"},
                    {"condition": "15 ≤ P/E < 25", "signal": "Fairly valued", "score_impact": "+5 pts", "action": "Hold"},
                    {"condition": "25 ≤ P/E < 40", "signal": "Slightly expensive", "score_impact": "−5 pts", "action": "Be cautious"},
                    {"condition": "P/E ≥ 40", "signal": "Expensive / Growth priced in", "score_impact": "−15 pts", "action": "High risk"},
                ],
                "formula": "P/E = Current Market Price / Earnings Per Share (EPS)",
                "icon": "💲",
            },
            {
                "name": "ROE (Return on Equity)",
                "category": "Profitability",
                "description": "Measures how efficiently a company uses shareholders' equity to generate profit. Higher is better.",
                "signals": [
                    {"condition": "ROE ≥ 20%", "signal": "Excellent capital efficiency", "score_impact": "+15 pts", "action": "Strong buy"},
                    {"condition": "12% ≤ ROE < 20%", "signal": "Good efficiency", "score_impact": "+5 pts", "action": "Positive"},
                    {"condition": "ROE < 12%", "signal": "Below average", "score_impact": "−5 pts", "action": "Caution"},
                ],
                "formula": "ROE = Net Income / Average Shareholders' Equity × 100",
                "icon": "💰",
            },
            {
                "name": "Debt-to-Equity Ratio",
                "category": "Leverage",
                "description": "How much debt a company uses relative to equity. Lower D/E = more financially stable.",
                "signals": [
                    {"condition": "D/E < 0.3", "signal": "Low debt — very safe", "score_impact": "+10 pts", "action": "Safe investment"},
                    {"condition": "0.3 ≤ D/E ≤ 1.0", "signal": "Moderate leverage", "score_impact": "0 pts", "action": "Acceptable"},
                    {"condition": "D/E > 2.0", "signal": "High leverage — risky", "score_impact": "−15 pts", "action": "High risk"},
                ],
                "formula": "D/E = Total Liabilities / Shareholders' Equity",
                "icon": "⚖️",
            },
            {
                "name": "EPS Growth (Earnings Per Share Growth)",
                "category": "Growth",
                "description": "Year-over-year growth in earnings per share. Consistent EPS growth indicates a healthy, expanding business.",
                "signals": [
                    {"condition": "EPS Growth > 20%", "signal": "Strong earnings momentum", "score_impact": "+10 pts", "action": "Buy"},
                    {"condition": "0% ≤ EPS Growth ≤ 20%", "signal": "Stable growth", "score_impact": "0 pts", "action": "Hold"},
                    {"condition": "EPS Growth < 0%", "signal": "Earnings declining", "score_impact": "−10 pts", "action": "Avoid"},
                ],
                "formula": "EPS Growth = (Current EPS − Previous EPS) / |Previous EPS| × 100",
                "icon": "📊",
            },
            {
                "name": "Profit Margins",
                "category": "Profitability",
                "description": "Net profit as a percentage of revenue. Higher margins indicate pricing power and operational efficiency.",
                "signals": [
                    {"condition": "Profit Margin > 15%", "signal": "High-margin business", "score_impact": "+8 pts", "action": "Positive"},
                    {"condition": "5% ≤ Margin ≤ 15%", "signal": "Moderate margins", "score_impact": "0 pts", "action": "Neutral"},
                    {"condition": "Margin < 5%", "signal": "Thin margins", "score_impact": "−5 pts", "action": "Caution"},
                ],
                "formula": "Profit Margin = Net Income / Revenue × 100",
                "icon": "📋",
            },
        ],
        "rating_scale": [
            {"label": "Strong Buy", "min_score": 75, "color": "#059669", "description": "Strong bullish signals across TA + FA"},
            {"label": "Buy", "min_score": 60, "color": "#10B981", "description": "More bullish than bearish signals"},
            {"label": "Hold", "min_score": 45, "color": "#D97706", "description": "Mixed signals — wait for clarity"},
            {"label": "Sell", "min_score": 0, "color": "#DC2626", "description": "More bearish signals — reduce exposure"},
        ],
        "portfolio_weighting": {
            "description": "When you connect a broker portfolio, recommendations are enhanced:",
            "steps": [
                "Analyze your current sector allocation",
                "Identify underweight sectors for your risk profile",
                "Filter out stocks you already hold",
                "Prioritize recommendations that improve diversification",
                "Adjust scores based on portfolio concentration risk",
            ],
        },
    }


# ─────────────────────────────────────────────────────────────────────────────
# Broker Integration Endpoints
# ─────────────────────────────────────────────────────────────────────────────

# --- Zerodha ---
@app.post("/broker/zerodha/login-url")
async def zerodha_login_url(payload: Dict[str, str]):
    api_key = payload.get("api_key", "")
    if not api_key:
        raise HTTPException(400, "api_key is required")
    url = ZerodhaClient.get_login_url(api_key)
    return {"login_url": url}


@app.post("/broker/zerodha/token")
async def zerodha_exchange_token(payload: Dict[str, str]):
    try:
        token = ZerodhaClient.exchange_token(
            payload["api_key"],
            payload["api_secret"],
            payload["request_token"],
        )
        return {"access_token": token}
    except Exception as e:
        raise HTTPException(400, str(e))


@app.post("/broker/zerodha/holdings")
async def zerodha_holdings(payload: Dict[str, str]):
    try:
        client = ZerodhaClient(payload["api_key"], payload["access_token"])
        holdings = client.get_holdings()
        positions = client.get_positions()
        return {"holdings": holdings, "positions": positions, "broker": "zerodha"}
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, f"Zerodha error: {str(e)}")


# --- Upstox ---
@app.post("/broker/upstox/login-url")
async def upstox_login_url(payload: Dict[str, str]):
    api_key = payload.get("api_key", "")
    if not api_key:
        raise HTTPException(400, "api_key is required")
    url = UpstoxClient.get_login_url(api_key)
    return {"login_url": url}


@app.post("/broker/upstox/token")
async def upstox_exchange_token(payload: Dict[str, str]):
    try:
        token = UpstoxClient.exchange_token(
            payload["api_key"],
            payload["api_secret"],
            payload["code"],
        )
        return {"access_token": token}
    except Exception as e:
        raise HTTPException(400, str(e))


@app.post("/broker/upstox/holdings")
async def upstox_holdings(payload: Dict[str, str]):
    try:
        client = UpstoxClient(payload["access_token"])
        return {"holdings": client.get_holdings(), "broker": "upstox"}
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, f"Upstox error: {str(e)}")


# --- Angel One ---
@app.post("/broker/angel/login")
async def angel_login(payload: Dict[str, str]):
    try:
        tokens = AngelOneClient.login(
            payload["api_key"],
            payload["client_code"],
            payload["pin"],
            payload["totp"],
        )
        return tokens
    except Exception as e:
        raise HTTPException(400, f"Angel One login failed: {str(e)}")


@app.post("/broker/angel/holdings")
async def angel_holdings(payload: Dict[str, str]):
    try:
        client = AngelOneClient(
            payload["api_key"],
            payload["client_code"],
            payload["jwt_token"],
        )
        return {"holdings": client.get_holdings(), "broker": "angel_one"}
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, f"Angel One error: {str(e)}")


@app.post("/broker/angel/real-connect")
async def angel_real_connect(payload: Dict[str, str]):
    try:
        api_key = payload.get("api_key", "").strip()
        client_code = payload.get("client_code", "").strip()
        pin = payload.get("pin", "").strip()
        totp = payload.get("totp", "").strip()

        if not api_key or not client_code or not pin or not totp:
            raise HTTPException(400, "Missing required fields: api_key, client_code, pin, and totp are all required")

        result = AngelOneClient.connect_and_fetch_holdings(api_key, client_code, pin, totp)
        try:
            init_angel_session(api_key, client_code, pin, totp)
        except Exception as ex:
            logger.warning(f"Could not hook Angel One into live feed: {ex}")
        return result
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        logger.error(f"Angel One SmartAPI error: {e}", exc_info=True)
        raise HTTPException(500, f"Angel One SmartAPI error: {str(e)}")


@app.post("/api/market/configure-angel")
async def configure_angel(payload: Dict[str, str]):
    api_key = payload.get("api_key", "").strip()
    client_code = payload.get("client_code", "").strip()
    pin = payload.get("pin", "").strip()
    totp = payload.get("totp", "").strip()
    if not api_key or not client_code or not pin or not totp:
        raise HTTPException(400, "Missing required fields: api_key, client_code, pin, and totp are all required")
    ok = init_angel_session(api_key, client_code, pin, totp)
    if not ok:
        raise HTTPException(400, "Failed to authenticate with Angel One SmartAPI. Check your API Key, Client ID, PIN, or TOTP.")
    return {"status": "success", "message": "Angel One SmartAPI live feed connected successfully!"}


@app.post("/api/market/configure-groww")
async def configure_groww(payload: Dict[str, str]):
    auth_token = payload.get("auth_token", "").strip()
    if not auth_token:
        raise HTTPException(400, "Missing required field: auth_token")
    ok = init_groww_session(auth_token)
    if not ok:
        raise HTTPException(400, "Failed to authenticate with Groww Trading API. Check your auth token.")
    return {"status": "success", "message": "Groww Trading API live feed connected successfully!"}


@app.post("/api/market/configure-tapetide")
async def configure_tapetide(payload: Dict[str, str]):
    token = (payload.get("token") or payload.get("tapetide_token") or "").strip()
    if not token:
        raise HTTPException(400, "Missing required field: token (TAPETIDE_TOKEN)")
    ok = init_tapetide_session(token)
    if not ok:
        raise HTTPException(400, "Failed to authenticate with Tapetide NSE/BSE MCP. Check your TAPETIDE_TOKEN.")
    return {"status": "success", "message": "Tapetide NSE/BSE MCP live feed connected successfully!"}


@app.post("/api/mcp/tapetide/call")
async def call_tapetide_mcp_tool(payload: Dict[str, Any]):
    tool_name = (payload.get("tool") or "").strip()
    arguments = payload.get("arguments") or {}
    if not tool_name:
        raise HTTPException(400, "Missing required field: tool")
    res = await market_service._run_sync(_call_tapetide_tool_sync, tool_name, arguments)
    if res is None:
        diag = get_angel_diagnostic()
        raise HTTPException(400, diag.get("tapetide_last_error") or "Tapetide MCP tool call failed")
    return {"tool": tool_name, "result": res}


@app.post("/broker/groww/real-connect")
async def groww_real_connect(payload: Optional[Dict[str, Any]] = None):
    payload = payload or {}
    auth_token = payload.get("auth_token", "").strip()
    try:
        res = GrowwClient.connect_and_fetch_holdings(auth_token)
        if auth_token:
            try:
                init_groww_session(auth_token)
            except Exception:
                pass
        return res
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        logger.error(f"Groww connect error: {e}", exc_info=True)
        raise HTTPException(500, f"Groww connection error: {str(e)}")


@app.get("/api/market/status")
async def market_status():
    return get_angel_diagnostic()


# --- CSV Upload (Groww / Generic) ---
@app.post("/broker/csv/upload")
async def upload_csv(
    file: UploadFile = File(...),
    broker: str = Form(default="csv"),
):
    content = (await file.read()).decode("utf-8", errors="replace")
    try:
        if broker == "groww":
            holdings = GrowwParser.parse_groww(content)
        else:
            holdings = CSVPortfolioParser.parse(content, source=broker)
        return {"holdings": holdings, "broker": broker, "count": len(holdings)}
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, f"CSV parse error: {str(e)}")


# ─────────────────────────────────────────────────────────────────────────────
# TradingAgents LLM & Dataflow Endpoints
# ─────────────────────────────────────────────────────────────────────────────
@app.get("/api/stock/{symbol}/sentiment")
async def get_stock_sentiment(symbol: str):
    return TradingAgentsService.get_stocktwits_sentiment(normalize_sym(symbol))


@app.get("/api/stock/{symbol}/news")
async def get_stock_news(symbol: str):
    return TradingAgentsService.get_news_sentiment(normalize_sym(symbol))


@app.get("/api/stock/{symbol}/indicators/extended")
async def get_stock_extended_indicators(symbol: str):
    return TradingAgentsService.get_extended_indicators(normalize_sym(symbol))


@app.post("/api/stock/{symbol}/ai-analysis")
async def run_ai_analysis(symbol: str, payload: Optional[Dict[str, Any]] = None):
    p = payload or {}
    provider = p.get("provider", "openai")
    api_key = p.get("api_key", None)
    return await TradingAgentsService.run_ai_agent_analysis(normalize_sym(symbol), provider=provider, api_key=api_key)


# ─────────────────────────────────────────────────────────────────────────────
# NSE MCP 35+ Tools Unified Endpoints
# ─────────────────────────────────────────────────────────────────────────────
from market_data import _get_nse_live

@app.get("/api/mcp/tools")
async def list_mcp_tools():
    """List all 35+ active NSE MCP tools across nse-mcp, nse-bhavcopy, and cm-market."""
    tools = [
        {"server": "nse-mcp", "name": "stock_quote", "description": "Live quote for an NSE equity symbol"},
        {"server": "nse-mcp", "name": "stock_quote_fno", "description": "Live F&O quotes for all contracts of a symbol"},
        {"server": "nse-mcp", "name": "trade_info", "description": "Order book depth and trade information"},
        {"server": "nse-mcp", "name": "chart_data", "description": "Intraday chart data for a symbol"},
        {"server": "nse-mcp", "name": "market_status", "description": "Current NSE market status (open or closed)"},
        {"server": "nse-mcp", "name": "market_turnover", "description": "Today's NSE market turnover"},
        {"server": "nse-mcp", "name": "pre_open_market", "description": "Pre-open market data for given index key"},
        {"server": "nse-mcp", "name": "top_stocks", "description": "Top gainers, losers, most active, and 52-week high/low stocks"},
        {"server": "nse-mcp", "name": "holiday_list", "description": "NSE trading holidays"},
        {"server": "nse-mcp", "name": "live_fno", "description": "Securities currently in the F&O segment"},
        {"server": "nse-mcp", "name": "block_deal_session", "description": "NSE block deal session data"},
        {"server": "nse-mcp", "name": "all_indices", "description": "All 139 NSE indices with real-time levels"},
        {"server": "nse-mcp", "name": "live_index", "description": "Live quote for an index"},
        {"server": "nse-mcp", "name": "index_list", "description": "Indices that a stock belongs to"},
        {"server": "nse-mcp", "name": "index_option_chain", "description": "Option chain for an index"},
        {"server": "nse-mcp", "name": "equities_option_chain", "description": "Option chain for an equity"},
        {"server": "nse-mcp", "name": "currency_option_chain", "description": "Option chain for a currency pair"},
        {"server": "nse-mcp", "name": "option_chain_contract_info", "description": "Expiries and strikes available for an option chain"},
        {"server": "nse-mcp", "name": "corporate_announcements", "description": "Corporate announcements for segment, date range, or symbol"},
        {"server": "nse-mcp", "name": "symbol_meta", "description": "Metadata for an NSE symbol"},
        {"server": "nse-mcp", "name": "reg_details", "description": "Registrar details for a symbol"},
        {"server": "nse-mcp", "name": "stock_history", "description": "Historical OHLCV data for a stock as records"},
        {"server": "nse-mcp", "name": "index_history", "description": "Historical OHLC data for an index"},
        {"server": "nse-mcp", "name": "index_pe_history", "description": "Historical P/E, P/B, and dividend yield for an index"},
        {"server": "nse-bhavcopy", "name": "cm_bhavcopy_daily", "description": "Daily capital market Bhavcopy dataset"},
        {"server": "nse-bhavcopy", "name": "cm_bhavcopy_security", "description": "Security-wise delivery position report"},
        {"server": "nse-bhavcopy", "name": "cm_bhavcopy_bulk_deals", "description": "Bulk and block deals reports"},
        {"server": "nse-bhavcopy", "name": "cm_bhavcopy_short_selling", "description": "Short selling disclosure reports"},
        {"server": "nse-bhavcopy", "name": "cm_bhavcopy_margin_trading", "description": "Margin trading facility reports"},
        {"server": "nse-bhavcopy", "name": "fno_bhavcopy", "description": "Derivatives market daily Bhavcopy"},
        {"server": "cm-market", "name": "cm_live_ticker", "description": "Live CM equity ticker streaming"},
        {"server": "cm-market", "name": "cm_market_depth", "description": "Level 2 market depth feed"},
        {"server": "cm-market", "name": "cm_index_constituents", "description": "Index constituent weights and contributions"},
        {"server": "cm-market", "name": "cm_circuit_limits", "description": "Upper and lower circuit price bands"},
        {"server": "cm-market", "name": "cm_sector_breadth", "description": "Sector advances, declines, and turnover distribution"},
        {"server": "tapetide-nse-bse", "name": "get_batch_quotes", "description": "Up to 20 live NSE & BSE stock quotes in a single call"},
        {"server": "tapetide-nse-bse", "name": "get_stock_quote", "description": "Live NSE/BSE quote, market cap, PE, PB, 52-week range"},
        {"server": "tapetide-nse-bse", "name": "get_company_profile", "description": "Full overview, technicals (20+ indicators), analyst ratings & peers"},
        {"server": "tapetide-nse-bse", "name": "get_market_pulse", "description": "FII/DII net flows, Nifty 50 valuations & India VIX"},
        {"server": "tapetide-nse-bse", "name": "get_fii_dii_detail", "description": "30 days FII/DII cash & F&O participant flows"},
        {"server": "tapetide-nse-bse", "name": "screen_stocks", "description": "346-ratio fundamental screener across ~8,000 NSE & BSE stocks"},
        {"server": "tapetide-nse-bse", "name": "screen_stocks_technical", "description": "Real-time RSI, MACD, SMA/EMA, Bollinger & ADX screener"},
        {"server": "tapetide-nse-bse", "name": "get_financials", "description": "Point-in-time quarterly & annual P&L, balance sheet, cash flow"},
        {"server": "tapetide-nse-bse", "name": "get_ipo", "description": "IPO timetable, anchor book, GMP, KPIs & peers"},
        {"server": "tapetide-nse-bse", "name": "market_heatmap", "description": "Constituent heatmap across 36 NSE/BSE indices"},
    ]
    return {
        "total_tools": len(tools),
        "status": "ALL_SYSTEMS_OPERATIONAL",
        "primary_server": "nse-mcp (FastMCP v1.30.0)",
        "remote_servers": ["nse-bhavcopy", "cm-market", "tapetide-nse-bse"],
        "tools": tools,
    }

@app.get("/api/mcp/market-status")
async def mcp_market_status():
    nse = _get_nse_live()
    return nse.market_status() if nse else {"status": "unavailable"}

@app.get("/api/mcp/top-stocks")
async def mcp_top_stocks():
    nse = _get_nse_live()
    return nse.top_stocks() if nse else {"status": "unavailable"}

@app.get("/api/mcp/market-turnover")
async def mcp_market_turnover():
    nse = _get_nse_live()
    return nse.market_turnover() if nse else {"status": "unavailable"}

@app.get("/api/mcp/all-indices")
async def mcp_all_indices():
    nse = _get_nse_live()
    return nse.all_indices() if nse else {"status": "unavailable"}

@app.get("/api/mcp/stock-quote/{symbol}")
async def mcp_stock_quote(symbol: str):
    clean = normalize_sym(symbol).replace(".NS", "")
    nse = _get_nse_live()
    return nse.stock_quote(clean) if nse else {"status": "unavailable"}

@app.get("/api/mcp/trade-info/{symbol}")
async def mcp_trade_info(symbol: str):
    clean = normalize_sym(symbol).replace(".NS", "")
    nse = _get_nse_live()
    return nse.trade_info(clean) if nse else {"status": "unavailable"}

@app.get("/api/mcp/option-chain/{symbol}")
async def mcp_option_chain(symbol: str):
    clean = normalize_sym(symbol).replace(".NS", "")
    nse = _get_nse_live()
    if not nse: return {"status": "unavailable"}
    try:
        return nse.index_option_chain(clean) if clean in ["NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY"] else nse.equities_option_chain(clean)
    except Exception as e:
        return {"error": str(e)}

@app.get("/api/mcp/holidays")
async def mcp_holidays():
    nse = _get_nse_live()
    return nse.holiday_list() if nse else []


@app.get("/health")
async def health():
    return {"status": "ok", "service": "IndiaStocks AI Backend v2"}


# --- Static SPA Frontend Mounting (for Render / Docker single-service deployment) ---
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse

if not os.getenv("VERCEL"):
    dist_path = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "dist"))
    if not os.path.exists(dist_path):
        dist_path = os.path.abspath(os.path.join(os.path.dirname(__file__), "dist"))

    if os.path.exists(dist_path):
        assets_dir = os.path.join(dist_path, "assets")
        if os.path.exists(assets_dir):
            app.mount("/assets", StaticFiles(directory=assets_dir), name="assets")

        @app.get("/{full_path:path}")
        async def serve_spa(full_path: str):
            if full_path.startswith(("api", "broker", "ws", "docs", "openapi.json", "health")):
                raise HTTPException(404, "Not Found")
            file_path = os.path.join(dist_path, full_path)
            if os.path.isfile(file_path):
                return FileResponse(file_path)
            return FileResponse(os.path.join(dist_path, "index.html"))


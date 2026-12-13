import React, { useEffect, useState } from 'react'
import { Briefcase, ShieldCheck, AlertTriangle, TrendingUp, TrendingDown, XCircle, RotateCcw, ArrowRight } from 'lucide-react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useApp } from '../App'
import { API } from '../config'

const QUICK_SYMBOLS = ['NIFTY', 'BANKNIFTY', 'SENSEX', 'RELIANCE', 'HDFCBANK', 'ICICIBANK', 'TATAMOTORS', 'INFY', 'TCS', 'SBIN', 'SUZLON']

function fmtInr(v, signed = false) {
  if (v === undefined || v === null || Number.isNaN(Number(v))) return '—'
  const n = Number(v)
  const prefix = signed && n > 0 ? '+' : (n < 0 ? '−' : '')
  return `${prefix}₹${Math.abs(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

export default function PaperTradingPage() {
  const { ticks, indices, token } = useApp()
  const authHeaders = token ? { Authorization: `Bearer ${token}` } : {}
  const navigate = useNavigate()
  const location = useLocation()
  const [state, setState] = useState({ positions: [], trades: [], summary: {} })
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [errMsg, setErrMsg] = useState('')
  const [okMsg, setOkMsg] = useState('')

  // Order Ticket Form
  const [symbol, setSymbol] = useState('RELIANCE')
  const [direction, setDirection] = useState('long')
  const [qty, setQty] = useState(10)
  const [entry, setEntry] = useState('')
  const [stop, setStop] = useState('')
  const [target, setTarget] = useState('')
  const [note, setNote] = useState('')
  const [livePrice, setLivePrice] = useState(null)

  // Pre-Trade Checklist (4 items from Bhanu-Indian-Day-Trader)
  const [checks, setChecks] = useState([false, false, false, false])

  // Risk Guardian Calculator
  const [rgCapital, setRgCapital] = useState(100000)
  const [rgRiskPct, setRgRiskPct] = useState(1.0)
  const [rgEntry, setRgEntry] = useState(1340)
  const [rgStop, setRgStop] = useState(1325)

  const fetchPaperState = async (silent = false) => {
    if (!silent) setLoading(true)
    try {
      const res = await fetch(`${API}/api/paper/state`, { headers: authHeaders })
      if (res.ok) {
        const d = await res.json()
        setState(d)
      }
    } catch (_) {}
    if (!silent) setLoading(false)
  }

  const refreshSelectedSymbolPrice = async (sym) => {
    const clean = (sym || '').trim().toUpperCase()
    if (!clean) return
    const idxMap = { NIFTY: 'NSEI', 'NIFTY 50': 'NSEI', BANKNIFTY: 'NSEBANK', SENSEX: 'BSESN' }
    if (idxMap[clean]) {
      const found = (indices || []).find(i => i.symbol?.replace('^', '') === idxMap[clean])
      if (found?.price) {
        setLivePrice(found.price)
        return
      }
    }
    if (ticks?.[clean]?.price) {
      setLivePrice(ticks[clean].price)
      return
    }
    try {
      const qSym = clean === 'NIFTY' ? '^NSEI' : clean === 'BANKNIFTY' ? '^NSEBANK' : clean === 'SENSEX' ? '^BSESN' : clean
      const res = await fetch(`${API}/api/market/quotes?symbols=${encodeURIComponent(qSym)}&fresh=true`)
      if (res.ok) {
        const d = await res.json()
        const q = d?.quotes?.[0]
        if (q?.price > 0) setLivePrice(q.price)
      }
    } catch (_) {}
  }

  useEffect(() => {
    const params = new URLSearchParams(location.search)
    const pSym = params.get('symbol')
    const pDir = params.get('direction')
    const pEnt = params.get('entry')
    const pSl = params.get('stop')
    const pTp = params.get('target')
    if (pSym) setSymbol(pSym.replace('^', '').toUpperCase())
    if (pDir === 'long' || pDir === 'short') setDirection(pDir)
    if (pEnt) setEntry(pEnt)
    if (pSl) setStop(pSl)
    if (pTp) setTarget(pTp)
    fetchPaperState(false)
    const timer = setInterval(() => fetchPaperState(true), 4000)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    refreshSelectedSymbolPrice(symbol)
  }, [symbol])

  const autoFillLevels = (dir = direction, refPrice = livePrice) => {
    const p = Number(entry || refPrice || 0)
    if (!(p > 0)) return
    const riskDist = Math.max(0.5, Number((p * 0.008).toFixed(2)))
    if (dir === 'long') {
      setEntry(p.toFixed(2))
      setStop((p - riskDist).toFixed(2))
      setTarget((p + 2 * riskDist).toFixed(2))
      setRgEntry(p.toFixed(2))
      setRgStop((p - riskDist).toFixed(2))
    } else {
      setEntry(p.toFixed(2))
      setStop((p + riskDist).toFixed(2))
      setTarget((p - 2 * riskDist).toFixed(2))
      setRgEntry(p.toFixed(2))
      setRgStop((p + riskDist).toFixed(2))
    }
  }

  const handleOpenOrder = async (e) => {
    e.preventDefault()
    setErrMsg('')
    setOkMsg('')
    if (!stop || !target || !qty) {
      setErrMsg('Please fill Quantity, Stop Loss, and Target (or click Auto 1:2 Levels).')
      return
    }
    setSubmitting(true)
    try {
      const res = await fetch(`${API}/api/paper/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          symbol: symbol.trim().toUpperCase(),
          direction,
          qty: Number(qty),
          entry: entry ? Number(entry) : null,
          stop: Number(stop),
          target: Number(target),
          note: note.trim(),
        }),
      })
      const d = await res.json()
      if (!res.ok) throw new Error(d?.detail || 'Order rejected')
      setOkMsg(`Opened Paper ${direction.toUpperCase()} ${d.position.symbol} (${d.position.id}) @ ₹${d.position.entry}`)
      setNote('')
      await fetchPaperState(true)
    } catch (err) {
      setErrMsg(err.message)
    }
    setSubmitting(false)
  }

  const handleClosePosition = async (pos) => {
    setErrMsg('')
    setOkMsg('')
    try {
      const res = await fetch(`${API}/api/paper/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ pos_id: pos.id, exit_price: pos.ltp || null, reason: 'Manual square-off' }),
      })
      const d = await res.json()
      if (!res.ok) throw new Error(d?.detail || 'Close failed')
      setOkMsg(`Closed ${d.trade.symbol} (${d.trade.id}) · Realised ${fmtInr(d.trade.realised_pnl, true)} (${d.trade.r_multiple >= 0 ? '+' : ''}${d.trade.r_multiple}R)`)
      await fetchPaperState(true)
    } catch (err) {
      setErrMsg(err.message)
    }
  }

  const handleFlatAll = async () => {
    setErrMsg('')
    setOkMsg('')
    try {
      const res = await fetch(`${API}/api/paper/flat-all`, { method: 'POST', headers: authHeaders })
      const d = await res.json()
      setOkMsg(`15:15 Flat completed · Closed ${d.closed?.length || 0} position(s).`)
      await fetchPaperState(true)
    } catch (err) {
      setErrMsg(err.message)
    }
  }

  const handleReset = async () => {
    if (!window.confirm('Clear all open positions and closed paper trade history?')) return
    await fetch(`${API}/api/paper/reset`, { method: 'POST', headers: authHeaders })
    setOkMsg('Paper ledger reset.')
    fetchPaperState(true)
  }

  const summary = state.summary || {}
  const positions = state.positions || []
  const trades = state.trades || []
  const readyCount = checks.filter(Boolean).length

  // Risk Guardian Math
  const riskBudget = (Number(rgCapital) * Number(rgRiskPct)) / 100
  const unitRisk = Math.abs(Number(rgEntry) - Number(rgStop))
  const safeQty = unitRisk > 0 ? Math.max(0, Math.floor(riskBudget / unitRisk)) : 0
  const estCharges = safeQty > 0 ? Math.round(40 + Number(rgEntry) * safeQty * 0.001) : 0

  return (
    <div>
      {/* Header */}
      <div className="page-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <h1 style={{ margin: 0 }}>Paper Trading</h1>
            <span className="badge badge-green" style={{ fontSize: 11 }}>
              <Briefcase size={12} /> Paper Execution Only · No Real Orders
            </span>
          </div>
          <p style={{ marginTop: 4 }}>
            NSE paper trading desk with live MTM, immutable Stop Loss enforcement, Risk Guardian sizing &amp; 15:15 IST flat rule
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {summary.ist_time && (
            <span className="badge" style={{ fontSize: 11 }}>{summary.ist_time}</span>
          )}
          <button className="btn btn-secondary btn-sm" onClick={handleFlatAll} disabled={!positions.length}>
            <XCircle size={14} /> Flat All (15:15 Rule)
          </button>
          <button className="btn btn-ghost btn-sm" onClick={handleReset} title="Clear ledger">
            <RotateCcw size={14} /> Reset
          </button>
        </div>
      </div>

      {/* 15:15 Flat Reminder */}
      {summary.flat_reminder && (
        <div className="card" style={{ marginBottom: 16, borderColor: 'rgba(220, 38, 38, 0.5)', background: 'rgba(220, 38, 38, 0.08)', padding: '12px 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--clr-red)', fontWeight: 600, fontSize: 13 }}>
            <AlertTriangle size={16} />
            15:15 IST Intraday Flat Reminder: You still have {positions.length} open paper position(s). Square off before market close.
          </div>
          <button className="btn btn-primary btn-sm" onClick={handleFlatAll}>Square Off All</button>
        </div>
      )}

      {/* Summary KPI Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, marginBottom: 18 }}>
        <div className="card" style={{ padding: '14px 16px' }}>
          <div style={{ fontSize: 11, color: 'var(--clr-text-3)', fontWeight: 600 }}>LIVE UNREALIZED MTM</div>
          <div className="mono" style={{ fontSize: 22, fontWeight: 800, marginTop: 4, color: (summary.live_mtm ?? 0) >= 0 ? 'var(--clr-green)' : 'var(--clr-red)' }}>
            {fmtInr(summary.live_mtm ?? 0, true)}
          </div>
          <div style={{ fontSize: 11, color: 'var(--clr-text-3)', marginTop: 2 }}>{positions.length} open position(s)</div>
        </div>

        <div className="card" style={{ padding: '14px 16px' }}>
          <div style={{ fontSize: 11, color: 'var(--clr-text-3)', fontWeight: 600 }}>REALISED P&amp;L TODAY</div>
          <div className="mono" style={{ fontSize: 22, fontWeight: 800, marginTop: 4, color: (summary.realised_pnl_today ?? 0) >= 0 ? 'var(--clr-green)' : 'var(--clr-red)' }}>
            {fmtInr(summary.realised_pnl_today ?? 0, true)}
          </div>
          <div style={{ fontSize: 11, color: 'var(--clr-text-3)', marginTop: 2 }}>{summary.trades_today ?? 0} trade(s) closed today</div>
        </div>

        <div className="card" style={{ padding: '14px 16px' }}>
          <div style={{ fontSize: 11, color: 'var(--clr-text-3)', fontWeight: 600 }}>RISK TAKEN TODAY</div>
          <div className="mono" style={{ fontSize: 22, fontWeight: 800, marginTop: 4 }}>
            {fmtInr(summary.risk_taken_today ?? 0)}
          </div>
          <div style={{ fontSize: 11, color: 'var(--clr-text-3)', marginTop: 2 }}>Full max loss across all entries today</div>
        </div>

        <div className="card" style={{ padding: '14px 16px' }}>
          <div style={{ fontSize: 11, color: 'var(--clr-text-3)', fontWeight: 600 }}>JOURNAL STATS</div>
          <div className="mono" style={{ fontSize: 22, fontWeight: 800, marginTop: 4 }}>
            {summary.win_rate ?? 0}% Win
          </div>
          <div style={{ fontSize: 11, color: 'var(--clr-text-3)', marginTop: 2 }}>
            {summary.total_trades ?? 0} total closed · Net {fmtInr(summary.total_realised_pnl ?? 0, true)}
          </div>
        </div>
      </div>

      {/* Main Desk: Place Paper Order + Risk Guardian */}
      <div className="dash-grid" style={{ marginBottom: 20 }}>
        {/* Left: Place Order Desk */}
        <section className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
            <div>
              <div className="card-title">Paper Order Desk</div>
              <div className="card-subtitle">Stop is locked once open · Validates Stop &lt; Entry &lt; Target</div>
            </div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => autoFillLevels(direction, livePrice)}>
              Auto 1:2 Levels
            </button>
          </div>

          <form onSubmit={handleOpenOrder}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10, marginBottom: 12 }}>
              <div>
                <label style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--clr-text-2)', display: 'block', marginBottom: 4 }}>Symbol</label>
                <input
                  list="paper-symbols"
                  value={symbol}
                  onChange={e => setSymbol(e.target.value.toUpperCase())}
                  style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--clr-border)', background: 'var(--clr-surface-2)', color: 'var(--clr-text-1)', fontWeight: 600 }}
                />
                <datalist id="paper-symbols">
                  {QUICK_SYMBOLS.map(s => <option key={s} value={s} />)}
                </datalist>
                <div style={{ fontSize: 11, color: 'var(--clr-text-3)', marginTop: 3 }}>
                  Live: <strong className="mono">{livePrice ? fmtInr(livePrice) : 'Loading…'}</strong>
                </div>
              </div>

              <div>
                <label style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--clr-text-2)', display: 'block', marginBottom: 4 }}>Direction</label>
                <div className="tabs" style={{ marginBottom: 0 }}>
                  <button type="button" className={`tab-btn ${direction === 'long' ? 'active' : ''}`} onClick={() => { setDirection('long'); if (livePrice) autoFillLevels('long', livePrice) }}>
                    Long (BUY)
                  </button>
                  <button type="button" className={`tab-btn ${direction === 'short' ? 'active' : ''}`} onClick={() => { setDirection('short'); if (livePrice) autoFillLevels('short', livePrice) }}>
                    Short (SELL)
                  </button>
                </div>
              </div>

              <div>
                <label style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--clr-text-2)', display: 'block', marginBottom: 4 }}>Quantity</label>
                <input type="number" min="1" value={qty} onChange={e => setQty(e.target.value)} style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--clr-border)', background: 'var(--clr-surface-2)', color: 'var(--clr-text-1)' }} />
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 10, marginBottom: 12 }}>
              <div>
                <label style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--clr-text-2)', display: 'block', marginBottom: 4 }}>Entry ₹ (blank = Live)</label>
                <input type="number" step="0.05" placeholder="Auto live LTP" value={entry} onChange={e => setEntry(e.target.value)} style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--clr-border)', background: 'var(--clr-surface-2)', color: 'var(--clr-text-1)' }} />
              </div>
              <div>
                <label style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--clr-text-2)', display: 'block', marginBottom: 4 }}>Stop Loss ₹</label>
                <input type="number" step="0.05" required value={stop} onChange={e => setStop(e.target.value)} style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--clr-border)', background: 'var(--clr-surface-2)', color: 'var(--clr-text-1)' }} />
              </div>
              <div>
                <label style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--clr-text-2)', display: 'block', marginBottom: 4 }}>Target ₹</label>
                <input type="number" step="0.05" required value={target} onChange={e => setTarget(e.target.value)} style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--clr-border)', background: 'var(--clr-surface-2)', color: 'var(--clr-text-1)' }} />
              </div>
              <div>
                <label style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--clr-text-2)', display: 'block', marginBottom: 4 }}>Setup Note</label>
                <input type="text" placeholder="e.g. ORB / Bull OB" value={note} onChange={e => setNote(e.target.value)} style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--clr-border)', background: 'var(--clr-surface-2)', color: 'var(--clr-text-1)' }} />
              </div>
            </div>

            {/* Pre-Trade Checklist */}
            <div style={{ background: 'var(--clr-surface-2)', border: '1px solid var(--clr-border)', borderRadius: 10, padding: '10px 12px', marginBottom: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <span style={{ fontSize: 11.5, fontWeight: 700 }}>PRE-TRADE CHECKLIST</span>
                <span className={`badge ${readyCount === 4 ? 'badge-green' : ''}`} style={{ fontSize: 10.5 }}>{readyCount} / 4 READY</span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 6, fontSize: 12 }}>
                {[
                  'Smart Money / Sector same direction?',
                  'Risk : Reward at least 1:2?',
                  'Fixed Stop Loss (no moving)?',
                  'Will close flat by 15:15 IST?',
                ].map((label, idx) => (
                  <label key={idx} style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={checks[idx]}
                      onChange={e => setChecks(prev => prev.map((v, i) => (i === idx ? e.target.checked : v)))}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
            </div>

            {errMsg && <div style={{ color: 'var(--clr-red)', fontSize: 12.5, marginBottom: 8 }}>{errMsg}</div>}
            {okMsg && <div style={{ color: 'var(--clr-green)', fontSize: 12.5, marginBottom: 8 }}>{okMsg}</div>}

            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <button className="btn btn-primary" type="submit" disabled={submitting}>
                {submitting ? 'Submitting…' : (direction === 'long' ? 'Place Paper BUY (Long)' : 'Place Paper SELL (Short)')}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => navigate(`/backtesting?symbol=${encodeURIComponent(symbol)}&direction=${direction}&entry=${entry || livePrice || ''}&stop=${stop}&target=${target}`)}
              >
                Test in Backtesting Time Machine <ArrowRight size={13} />
              </button>
            </div>
          </form>
        </section>

        {/* Right: Risk Guardian Position Sizer */}
        <section className="card">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
            <ShieldCheck size={18} color="var(--clr-primary)" />
            <div className="card-title">Risk Guardian &amp; Sizer</div>
          </div>
          <div className="card-subtitle" style={{ marginBottom: 12 }}>Position size capped by max risk per trade</div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 12 }}>
            <div>
              <label style={{ fontSize: 11, color: 'var(--clr-text-3)', display: 'block', marginBottom: 3 }}>Trading Capital ₹</label>
              <input type="number" step="10000" value={rgCapital} onChange={e => setRgCapital(e.target.value)} style={{ width: '100%', padding: '7px 9px', borderRadius: 8, border: '1px solid var(--clr-border)', background: 'var(--clr-surface-2)', color: 'var(--clr-text-1)' }} />
            </div>
            <div>
              <label style={{ fontSize: 11, color: 'var(--clr-text-3)', display: 'block', marginBottom: 3 }}>Risk / Trade (%)</label>
              <input type="number" step="0.25" value={rgRiskPct} onChange={e => setRgRiskPct(e.target.value)} style={{ width: '100%', padding: '7px 9px', borderRadius: 8, border: '1px solid var(--clr-border)', background: 'var(--clr-surface-2)', color: 'var(--clr-text-1)' }} />
            </div>
            <div>
              <label style={{ fontSize: 11, color: 'var(--clr-text-3)', display: 'block', marginBottom: 3 }}>Planned Entry ₹</label>
              <input type="number" step="0.05" value={rgEntry} onChange={e => setRgEntry(e.target.value)} style={{ width: '100%', padding: '7px 9px', borderRadius: 8, border: '1px solid var(--clr-border)', background: 'var(--clr-surface-2)', color: 'var(--clr-text-1)' }} />
            </div>
            <div>
              <label style={{ fontSize: 11, color: 'var(--clr-text-3)', display: 'block', marginBottom: 3 }}>Planned Stop Loss ₹</label>
              <input type="number" step="0.05" value={rgStop} onChange={e => setRgStop(e.target.value)} style={{ width: '100%', padding: '7px 9px', borderRadius: 8, border: '1px solid var(--clr-border)', background: 'var(--clr-surface-2)', color: 'var(--clr-text-1)' }} />
            </div>
          </div>

          <div className="kv"><span>Exact Safe Qty</span><strong className="mono" style={{ color: 'var(--clr-green)' }}>{safeQty} units</strong></div>
          <div className="kv"><span>Max Risk Budget</span><strong className="mono" style={{ color: 'var(--clr-red)' }}>{fmtInr(riskBudget)}</strong></div>
          <div className="kv"><span>Est. Brokerage + STT</span><strong className="mono">₹{estCharges}</strong></div>

          {safeQty > 0 && (
            <button type="button" className="btn btn-secondary btn-sm" style={{ width: '100%', marginTop: 10 }} onClick={() => setQty(safeQty)}>
              Apply {safeQty} units to Order Ticket
            </button>
          )}
        </section>
      </div>

      {/* Open Paper Positions */}
      <section className="card" style={{ padding: 0, marginBottom: 20, overflow: 'hidden' }}>
        <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--clr-border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="card-title">Open Paper Positions ({positions.length})</div>
            <div className="card-subtitle">Live 4s mark-to-market against exchange quotes</div>
          </div>
          <span className="badge badge-green" style={{ fontSize: 10.5 }}><span className="live-dot" style={{ width: 6, height: 6 }} /> Live MTM</span>
        </div>

        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>ID / Symbol</th>
                <th>Dir</th>
                <th style={{ textAlign: 'right' }}>Qty</th>
                <th style={{ textAlign: 'right' }}>Entry</th>
                <th style={{ textAlign: 'right' }}>Live LTP</th>
                <th style={{ textAlign: 'right' }}>SL / Target</th>
                <th style={{ textAlign: 'right' }}>Live MTM</th>
                <th style={{ textAlign: 'right' }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {positions.length === 0 ? (
                <tr><td colSpan={8} style={{ textAlign: 'center', padding: 24, color: 'var(--clr-text-3)' }}>{loading ? 'Loading paper ledger…' : 'No open paper positions — flat right now.'}</td></tr>
              ) : positions.map(p => (
                <tr key={p.id}>
                  <td>
                    <strong className="mono">{p.symbol}</strong>
                    <div style={{ fontSize: 10.5, color: 'var(--clr-text-3)' }}>{p.id}{p.note ? ` · ${p.note}` : ''}</div>
                  </td>
                  <td>
                    <span className={`badge ${p.direction === 'long' ? 'badge-green' : 'badge-red'}`} style={{ fontSize: 10.5 }}>
                      {p.direction === 'long' ? <TrendingUp size={11} /> : <TrendingDown size={11} />}
                      {p.direction.toUpperCase()}
                    </span>
                  </td>
                  <td style={{ textAlign: 'right' }} className="mono">{p.qty}</td>
                  <td style={{ textAlign: 'right' }} className="mono">{fmtInr(p.entry)}</td>
                  <td style={{ textAlign: 'right' }} className="mono"><strong>{fmtInr(p.ltp)}</strong></td>
                  <td style={{ textAlign: 'right' }} className="mono">
                    <span style={{ color: 'var(--clr-red)' }}>₹{p.stop}</span> / <span style={{ color: 'var(--clr-green)' }}>₹{p.target}</span>
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <strong className="mono" style={{ color: p.unrealised_pnl >= 0 ? 'var(--clr-green)' : 'var(--clr-red)' }}>
                      {fmtInr(p.unrealised_pnl, true)}
                    </strong>
                    <div style={{ fontSize: 10.5, color: 'var(--clr-text-3)' }}>
                      {p.r_multiple >= 0 ? '+' : ''}{p.r_multiple}R
                    </div>
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <button className="btn btn-secondary btn-sm" onClick={() => handleClosePosition(p)}>
                      Square Off
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Closed Trades Journal */}
      <section className="card" style={{ padding: 0, overflow: 'hidden' }}>
        <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--clr-border)' }}>
          <div className="card-title">Closed Paper Trades &amp; Journal ({trades.length})</div>
          <div className="card-subtitle">Realised P&amp;L and R-multiple recorded in local paper ledger</div>
        </div>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Symbol</th>
                <th>Dir</th>
                <th style={{ textAlign: 'right' }}>Qty</th>
                <th style={{ textAlign: 'right' }}>Entry → Exit</th>
                <th style={{ textAlign: 'right' }}>Realised P&amp;L</th>
                <th style={{ textAlign: 'right' }}>R-Multiple</th>
                <th>Exit Reason</th>
              </tr>
            </thead>
            <tbody>
              {trades.length === 0 ? (
                <tr><td colSpan={7} style={{ textAlign: 'center', padding: 24, color: 'var(--clr-text-3)' }}>No closed paper trades yet.</td></tr>
              ) : trades.slice(0, 25).map(t => (
                <tr key={t.id}>
                  <td>
                    <strong className="mono">{t.symbol}</strong>
                    <div style={{ fontSize: 10.5, color: 'var(--clr-text-3)' }}>{t.id}</div>
                  </td>
                  <td><span className={`badge ${t.direction === 'long' ? 'badge-green' : 'badge-red'}`} style={{ fontSize: 10 }}>{t.direction.toUpperCase()}</span></td>
                  <td style={{ textAlign: 'right' }} className="mono">{t.qty}</td>
                  <td style={{ textAlign: 'right' }} className="mono">₹{t.entry} → ₹{t.exit_price}</td>
                  <td style={{ textAlign: 'right', color: t.realised_pnl >= 0 ? 'var(--clr-green)' : 'var(--clr-red)', fontWeight: 700 }} className="mono">
                    {fmtInr(t.realised_pnl, true)}
                  </td>
                  <td style={{ textAlign: 'right', fontWeight: 700 }} className="mono">
                    {t.r_multiple >= 0 ? '+' : ''}{t.r_multiple}R
                  </td>
                  <td style={{ fontSize: 12, color: 'var(--clr-text-2)' }}>{t.exit_reason}{t.note ? ` · ${t.note}` : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}

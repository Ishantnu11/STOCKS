import React, { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { History, Play, Sparkles, AlertCircle, Briefcase } from 'lucide-react'
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid, Cell,
  AreaChart, Area, ReferenceLine,
} from 'recharts'
import { API } from '../config'

const PRESET_SYMBOLS = [
  { label: 'NIFTY 50', value: '^NSEI' },
  { label: 'BANK NIFTY', value: '^NSEBANK' },
  { label: 'SENSEX', value: '^BSESN' },
  { label: 'RELIANCE', value: 'RELIANCE' },
  { label: 'HDFCBANK', value: 'HDFCBANK' },
  { label: 'ICICIBANK', value: 'ICICIBANK' },
  { label: 'TATAMOTORS', value: 'TATAMOTORS' },
  { label: 'INFY', value: 'INFY' },
  { label: 'TCS', value: 'TCS' },
  { label: 'SBIN', value: 'SBIN' },
]

function verdictStyle(v = '') {
  if (v.includes('against')) return { bg: 'rgba(220, 38, 38, 0.14)', color: '#dc2626', label: v.toUpperCase() }
  if (v === 'strongly' || v === 'leans') return { bg: 'rgba(22, 163, 74, 0.15)', color: '#16a34a', label: `${v.toUpperCase()} FAVORABLE` }
  return { bg: 'rgba(217, 119, 6, 0.14)', color: '#d97706', label: (v || 'COIN FLIP').toUpperCase() }
}

export default function BacktestingPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const [mode, setMode] = useState('timemachine') // 'timemachine' | 'orb'

  // Time Machine (Monte Carlo) state
  const [symbol, setSymbol] = useState('^NSEI')
  const [direction, setDirection] = useState('long')
  const [entry, setEntry] = useState('')
  const [stop, setStop] = useState('')
  const [target, setTarget] = useState('')
  const [replays, setReplays] = useState(10000)
  const [brokerage, setBrokerage] = useState(20)
  const [slippageBps, setSlippageBps] = useState(5)
  const [tmLoading, setTmLoading] = useState(false)
  const [tmError, setTmError] = useState('')
  const [tmResult, setTmResult] = useState(null)
  const [showNetHist, setShowNetHist] = useState(true)
  const [quickInfo, setQuickInfo] = useState(null)

  // Historical ORB Backtest state
  const [orbSymbol, setOrbSymbol] = useState('^NSEI')
  const [orbStrategy, setOrbStrategy] = useState('orb15')
  const [orbDirection, setOrbDirection] = useState('both')
  const [orbQty, setOrbQty] = useState(1)
  const [orbLoading, setOrbLoading] = useState(false)
  const [orbError, setOrbError] = useState('')
  const [orbResult, setOrbResult] = useState(null)

  const loadQuickLevels = async (sym = symbol, dir = direction, autoApply = true) => {
    try {
      const res = await fetch(`${API}/api/backtesting/quick-levels?symbol=${encodeURIComponent(sym)}`)
      if (!res.ok) return
      const d = await res.json()
      setQuickInfo(d)
      if (autoApply) {
        const pick = d[dir] || d.long
        setEntry(String(pick.entry))
        setStop(String(pick.stop))
        setTarget(String(pick.target))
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
    if (pSym) setSymbol(pSym)
    if (pDir === 'long' || pDir === 'short') setDirection(pDir)
    if (pEnt && pSl && pTp) {
      setEntry(pEnt)
      setStop(pSl)
      setTarget(pTp)
      loadQuickLevels(pSym || '^NSEI', pDir || 'long', false)
    } else {
      loadQuickLevels(pSym || symbol, pDir || direction, true)
    }
  }, [])

  const runTimeMachine = async (e) => {
    if (e) e.preventDefault()
    setTmError('')
    setTmLoading(true)
    try {
      const res = await fetch(`${API}/api/backtesting/time-machine`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: symbol.trim().toUpperCase(),
          direction,
          entry: Number(entry),
          stop: Number(stop),
          target: Number(target),
          n: Number(replays),
          brokerage_per_order: Number(brokerage),
          slippage_bps: Number(slippageBps),
        }),
      })
      const d = await res.json()
      if (!res.ok) throw new Error(d?.detail || 'Time Machine simulation failed')
      setTmResult(d)
    } catch (err) {
      setTmError(err.message)
    }
    setTmLoading(false)
  }

  const runOrbBacktest = async () => {
    setOrbError('')
    setOrbLoading(true)
    try {
      const qs = new URLSearchParams({
        symbol: orbSymbol.trim().toUpperCase(),
        strategy: orbStrategy,
        direction: orbDirection,
        brokerage_per_order: String(brokerage),
        slippage_bps: String(slippageBps),
        qty: String(orbQty),
      })
      const res = await fetch(`${API}/api/backtesting/orb?${qs}`)
      const d = await res.json()
      if (!res.ok) throw new Error(d?.detail || 'ORB backtest failed')
      setOrbResult(d)
    } catch (err) {
      setOrbError(err.message)
    }
    setOrbLoading(false)
  }

  useEffect(() => {
    if (mode === 'orb' && !orbResult && !orbLoading) {
      runOrbBacktest()
    }
  }, [mode])

  const histData = tmResult ? (showNetHist ? tmResult.histogram_net : tmResult.histogram) : []
  const vStyle = tmResult ? verdictStyle(tmResult.verdict) : null

  return (
    <div>
      {/* Header */}
      <div className="page-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <h1 style={{ margin: 0 }}>Backtesting</h1>
            <span className="badge badge-green" style={{ fontSize: 11 }}>
              <History size={12} /> Time Machine &amp; Strategy Replay
            </span>
          </div>
          <p style={{ marginTop: 4 }}>
            Monte Carlo 10,000-replay Time Machine + 60-day Historical 5m Session Replay (ORB 15m, ORB 30m, Rolling Channel)
          </p>
        </div>

        <div className="tabs" style={{ marginBottom: 0 }}>
          <button className={`tab-btn ${mode === 'timemachine' ? 'active' : ''}`} onClick={() => setMode('timemachine')}>
            ⏳ Time Machine (10,000 Replays)
          </button>
          <button className={`tab-btn ${mode === 'orb' ? 'active' : ''}`} onClick={() => setMode('orb')}>
            📊 Historical Strategy Backtest
          </button>
        </div>
      </div>

      {/* ─── MODE 1: TIME MACHINE (10,000 REPLAYS) ──────────────────────────────── */}
      {mode === 'timemachine' && (
        <div>
          <section className="card" style={{ marginBottom: 18 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
              <div>
                <div className="card-title">Trade Reality Check — 60-Day 5-Minute Time Machine</div>
                <div className="card-subtitle">
                  Draws from each instrument&apos;s own real 60-day intraday 5m sessions (±2 time-of-day bars) to test if Target hits before Stop Loss by 15:15 IST
                </div>
              </div>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => loadQuickLevels(symbol, direction, true)}>
                <Sparkles size={13} /> Auto-Fill ORB Levels
              </button>
            </div>

            <form onSubmit={runTimeMachine}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))', gap: 10, marginBottom: 12 }}>
                <div>
                  <label style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--clr-text-2)', display: 'block', marginBottom: 4 }}>Symbol / Index</label>
                  <input
                    list="bt-symbols"
                    value={symbol}
                    onChange={e => {
                      const val = e.target.value.toUpperCase()
                      setSymbol(val)
                    }}
                    onBlur={() => loadQuickLevels(symbol, direction, false)}
                    style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--clr-border)', background: 'var(--clr-surface-2)', color: 'var(--clr-text-1)', fontWeight: 600 }}
                  />
                  <datalist id="bt-symbols">
                    {PRESET_SYMBOLS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                  </datalist>
                  {quickInfo && (
                    <div style={{ fontSize: 10.5, color: 'var(--clr-text-3)', marginTop: 3 }}>
                      LTP ₹{quickInfo.ltp} · ORB {quickInfo.orb15_low}–{quickInfo.orb15_high} ({quickInfo.sessions_available}d)
                    </div>
                  )}
                </div>

                <div>
                  <label style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--clr-text-2)', display: 'block', marginBottom: 4 }}>Direction</label>
                  <div className="tabs" style={{ marginBottom: 0 }}>
                    <button type="button" className={`tab-btn ${direction === 'long' ? 'active' : ''}`} onClick={() => { setDirection('long'); loadQuickLevels(symbol, 'long', true) }}>Long</button>
                    <button type="button" className={`tab-btn ${direction === 'short' ? 'active' : ''}`} onClick={() => { setDirection('short'); loadQuickLevels(symbol, 'short', true) }}>Short</button>
                  </div>
                </div>

                <div>
                  <label style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--clr-text-2)', display: 'block', marginBottom: 4 }}>Entry ₹</label>
                  <input type="number" step="0.05" required value={entry} onChange={e => setEntry(e.target.value)} style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--clr-border)', background: 'var(--clr-surface-2)', color: 'var(--clr-text-1)' }} />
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
                  <label style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--clr-text-2)', display: 'block', marginBottom: 4 }}>Replays</label>
                  <select value={replays} onChange={e => setReplays(Number(e.target.value))} style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--clr-border)', background: 'var(--clr-surface-2)', color: 'var(--clr-text-1)' }}>
                    <option value={2500}>2,500</option>
                    <option value={5000}>5,000</option>
                    <option value={10000}>10,000 (Default)</option>
                  </select>
                </div>

                <div>
                  <label style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--clr-text-2)', display: 'block', marginBottom: 4 }}>Brokerage / Order ₹</label>
                  <input type="number" step="5" min="0" value={brokerage} onChange={e => setBrokerage(e.target.value)} style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--clr-border)', background: 'var(--clr-surface-2)', color: 'var(--clr-text-1)' }} />
                </div>

                <div>
                  <label style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--clr-text-2)', display: 'block', marginBottom: 4 }}>Slippage (bps/side)</label>
                  <input type="number" step="1" min="0" value={slippageBps} onChange={e => setSlippageBps(e.target.value)} style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--clr-border)', background: 'var(--clr-surface-2)', color: 'var(--clr-text-1)' }} />
                </div>
              </div>

              {tmError && <div style={{ color: 'var(--clr-red)', fontSize: 12.5, marginBottom: 10 }}>{tmError}</div>}

              <button className="btn btn-primary" type="submit" disabled={tmLoading}>
                <Play size={14} /> {tmLoading ? 'Simulating 10,000 Replays…' : 'Run Time Machine'}
              </button>
            </form>
          </section>

          {tmResult && (
            <>
              {/* Verdict + Outcome Cards */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: 12, marginBottom: 18 }}>
                <div className="card" style={{ padding: '14px 16px' }}>
                  <div style={{ fontSize: 11, color: 'var(--clr-text-3)', fontWeight: 600 }}>TIME MACHINE VERDICT</div>
                  <div style={{ marginTop: 6 }}>
                    <span style={{ fontSize: 13, fontWeight: 800, padding: '4px 9px', borderRadius: 6, background: vStyle.bg, color: vStyle.color }}>
                      {vStyle.label}
                    </span>
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--clr-text-3)', marginTop: 6 }}>
                    Decisive {tmResult.decisive_target_pct}% vs Break-even {tmResult.break_even_pct}% ({tmResult.edge_pts >= 0 ? '+' : ''}{tmResult.edge_pts} pts)
                  </div>
                </div>

                <div className="card" style={{ padding: '14px 16px' }}>
                  <div style={{ fontSize: 11, color: 'var(--clr-text-3)', fontWeight: 600 }}>TARGET HIT FIRST</div>
                  <div className="mono" style={{ fontSize: 22, fontWeight: 800, color: 'var(--clr-green)', marginTop: 4 }}>
                    {tmResult.target_first_pct}%
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--clr-text-3)', marginTop: 2 }}>R:R {tmResult.reward_risk} : 1 (Max +{tmResult.best_case_r}R)</div>
                </div>

                <div className="card" style={{ padding: '14px 16px' }}>
                  <div style={{ fontSize: 11, color: 'var(--clr-text-3)', fontWeight: 600 }}>STOP HIT FIRST</div>
                  <div className="mono" style={{ fontSize: 22, fontWeight: 800, color: 'var(--clr-red)', marginTop: 4 }}>
                    {tmResult.stop_first_pct}%
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--clr-text-3)', marginTop: 2 }}>Neither by 15:15: {tmResult.neither_pct}%</div>
                </div>

                <div className="card" style={{ padding: '14px 16px' }}>
                  <div style={{ fontSize: 11, color: 'var(--clr-text-3)', fontWeight: 600 }}>EXPECTED VALUE (AVG R)</div>
                  <div className="mono" style={{ fontSize: 22, fontWeight: 800, marginTop: 4, color: tmResult.avg_r_net >= 0 ? 'var(--clr-green)' : 'var(--clr-red)' }}>
                    {tmResult.avg_r_net >= 0 ? '+' : ''}{tmResult.avg_r_net}R Net
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--clr-text-3)', marginTop: 2 }}>
                    Gross {tmResult.avg_r >= 0 ? '+' : ''}{tmResult.avg_r}R · {tmResult.sessions_in_pool} sessions
                  </div>
                </div>
              </div>

              <div className="dash-grid" style={{ marginBottom: 18 }}>
                {/* R-Multiple Distribution Chart */}
                <section className="card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
                    <div>
                      <div className="card-title">{tmResult.n.toLocaleString()} Replays R-Distribution</div>
                      <div className="card-subtitle">{tmResult.first_day} to {tmResult.last_day}</div>
                    </div>
                    <div className="tabs" style={{ marginBottom: 0 }}>
                      <button className={`tab-btn ${showNetHist ? 'active' : ''}`} onClick={() => setShowNetHist(true)}>Net of Costs</button>
                      <button className={`tab-btn ${!showNetHist ? 'active' : ''}`} onClick={() => setShowNetHist(false)}>Gross</button>
                    </div>
                  </div>
                  <div style={{ height: 240 }}>
                    <ResponsiveContainer>
                      <BarChart data={histData} margin={{ top: 8, right: 8, bottom: 4, left: -12 }}>
                        <CartesianGrid vertical={false} stroke="var(--clr-border)" />
                        <XAxis dataKey="bucket" tick={{ fontSize: 10 }} />
                        <YAxis tick={{ fontSize: 10 }} tickFormatter={v => `${v}%`} />
                        <Tooltip formatter={(val) => [`${val}%`, 'Replays']} />
                        <Bar dataKey="pct" radius={[4, 4, 0, 0]}>
                          {histData.map((d, idx) => (
                            <Cell key={idx} fill={d.mid >= 0 ? '#16a34a' : '#dc2626'} />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </section>

                {/* Charges & Slippage Scenario Grid + Send to Paper */}
                <section className="card">
                  <div className="card-title" style={{ marginBottom: 4 }}>Charges &amp; Slippage Matrix</div>
                  <div className="card-subtitle" style={{ marginBottom: 10 }}>How Indian brokerage &amp; slippage affect Expected R</div>
                  <div className="table-scroll">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Brokerage</th>
                          <th>Slippage</th>
                          <th style={{ textAlign: 'right' }}>Cost / Trade</th>
                          <th style={{ textAlign: 'right' }}>Avg Net R</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(tmResult.cost_scenarios || []).map((c, idx) => (
                          <tr key={idx}>
                            <td className="mono">₹{c.brokerage}/ord</td>
                            <td className="mono">{c.slippage_bps} bps</td>
                            <td style={{ textAlign: 'right' }} className="mono">₹{c.cost_rs}</td>
                            <td style={{ textAlign: 'right', fontWeight: 700, color: c.avg_r_net >= 0 ? 'var(--clr-green)' : 'var(--clr-red)' }} className="mono">
                              {c.avg_r_net >= 0 ? '+' : ''}{c.avg_r_net}R
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <button
                    className="btn btn-primary btn-sm"
                    style={{ width: '100%', marginTop: 12 }}
                    onClick={() => navigate(`/paper?symbol=${encodeURIComponent(tmResult.symbol)}&direction=${tmResult.direction}&entry=${tmResult.entry}&stop=${tmResult.stop}&target=${tmResult.target}`)}
                  >
                    <Briefcase size={14} /> Practice This Setup in Paper Trading
                  </button>
                </section>
              </div>

              {/* Limitations Disclosure */}
              <section className="card" style={{ padding: '14px 16px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 13, marginBottom: 6 }}>
                  <AlertCircle size={15} color="var(--clr-text-3)" />
                  Methodological Assumptions &amp; Limitations
                </div>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: 'var(--clr-text-2)', lineHeight: 1.6 }}>
                  {(tmResult.limitations || []).map((l, i) => <li key={i}>{l}</li>)}
                </ul>
              </section>
            </>
          )}
        </div>
      )}

      {/* ─── MODE 2: HISTORICAL STRATEGY BACKTEST (60D REAL 5M SESSIONS) ─────── */}
      {mode === 'orb' && (
        <div>
          <section className="card" style={{ marginBottom: 18 }}>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
              <div>
                <label style={{ fontSize: 11.5, fontWeight: 600, display: 'block', marginBottom: 4 }}>Symbol / Index</label>
                <input
                  list="bt-symbols"
                  value={orbSymbol}
                  onChange={e => setOrbSymbol(e.target.value.toUpperCase())}
                  style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid var(--clr-border)', background: 'var(--clr-surface-2)', color: 'var(--clr-text-1)', fontWeight: 600, width: 150 }}
                />
              </div>
              <div>
                <label style={{ fontSize: 11.5, fontWeight: 600, display: 'block', marginBottom: 4 }}>Strategy</label>
                <select value={orbStrategy} onChange={e => setOrbStrategy(e.target.value)} style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid var(--clr-border)', background: 'var(--clr-surface-2)', color: 'var(--clr-text-1)' }}>
                  <option value="orb15">15-minute ORB (09:15–09:30)</option>
                  <option value="orb30">30-minute ORB (09:15–09:45)</option>
                  <option value="channel">Rolling 6-bar Breakout</option>
                </select>
              </div>
              <div>
                <label style={{ fontSize: 11.5, fontWeight: 600, display: 'block', marginBottom: 4 }}>Side</label>
                <select value={orbDirection} onChange={e => setOrbDirection(e.target.value)} style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid var(--clr-border)', background: 'var(--clr-surface-2)', color: 'var(--clr-text-1)' }}>
                  <option value="both">Both (Long + Short)</option>
                  <option value="long">Long Only</option>
                  <option value="short">Short Only</option>
                </select>
              </div>
              <div>
                <label style={{ fontSize: 11.5, fontWeight: 600, display: 'block', marginBottom: 4 }}>Qty / Trade</label>
                <input type="number" min="1" value={orbQty} onChange={e => setOrbQty(Math.max(1, Number(e.target.value)))} style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid var(--clr-border)', background: 'var(--clr-surface-2)', color: 'var(--clr-text-1)', width: 100 }} />
              </div>
              <button className="btn btn-primary" onClick={runOrbBacktest} disabled={orbLoading}>
                <Play size={14} /> {orbLoading ? 'Running Replay…' : 'Run Historical Backtest'}
              </button>
            </div>
            {orbError && <div style={{ color: 'var(--clr-red)', fontSize: 12.5, marginTop: 10 }}>{orbError}</div>}
          </section>

          {orbResult && (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, marginBottom: 18 }}>
                <div className="card" style={{ padding: '14px 16px' }}>
                  <div style={{ fontSize: 11, color: 'var(--clr-text-3)', fontWeight: 600 }}>RANGE REPLAYED</div>
                  <strong style={{ fontSize: 16, display: 'block', marginTop: 4 }}>{orbResult.first_day} → {orbResult.last_day}</strong>
                  <div style={{ fontSize: 11, color: 'var(--clr-text-3)', marginTop: 2 }}>{orbResult.sessions} full sessions · {orbResult.combined.fires} setups fired</div>
                </div>
                <div className="card" style={{ padding: '14px 16px' }}>
                  <div style={{ fontSize: 11, color: 'var(--clr-text-3)', fontWeight: 600 }}>OUTCOMES (2R TARGET)</div>
                  <strong className="mono" style={{ fontSize: 18, display: 'block', marginTop: 4 }}>
                    <span style={{ color: 'var(--clr-green)' }}>{orbResult.combined.target_wins}W</span> / <span style={{ color: 'var(--clr-red)' }}>{orbResult.combined.stop_losses}L</span> / {orbResult.combined.neither}F
                  </strong>
                  <div style={{ fontSize: 11, color: 'var(--clr-text-3)', marginTop: 2 }}>W=Target, L=Stop, F=15:15 Flat</div>
                </div>
                <div className="card" style={{ padding: '14px 16px' }}>
                  <div style={{ fontSize: 11, color: 'var(--clr-text-3)', fontWeight: 600 }}>NET P&amp;L ({orbResult.qty} QTY)</div>
                  <strong className="mono" style={{ fontSize: 20, display: 'block', marginTop: 4, color: orbResult.combined.net_pnl >= 0 ? 'var(--clr-green)' : 'var(--clr-red)' }}>
                    {orbResult.combined.net_pnl >= 0 ? '+' : '−'}₹{Math.abs(orbResult.combined.net_pnl).toLocaleString('en-IN')}
                  </strong>
                  <div style={{ fontSize: 11, color: 'var(--clr-text-3)', marginTop: 2 }}>After ₹{brokerage}/ord &amp; {slippageBps}bps slippage</div>
                </div>
                <div className="card" style={{ padding: '14px 16px' }}>
                  <div style={{ fontSize: 11, color: 'var(--clr-text-3)', fontWeight: 600 }}>MAX DRAWDOWN</div>
                  <strong className="mono" style={{ fontSize: 20, display: 'block', marginTop: 4, color: 'var(--clr-red)' }}>
                    ₹{orbResult.combined.max_drawdown.toLocaleString('en-IN')}
                  </strong>
                  <div style={{ fontSize: 11, color: 'var(--clr-text-3)', marginTop: 2 }}>Peak-to-trough equity drop</div>
                </div>
              </div>

              {/* Equity Curve */}
              <section className="card" style={{ marginBottom: 18 }}>
                <div className="card-title" style={{ marginBottom: 4 }}>Cumulative Equity Curve (Net P&amp;L ₹)</div>
                <div className="card-subtitle" style={{ marginBottom: 12 }}>{orbResult.strategy_label} on {orbResult.symbol}</div>
                <div style={{ height: 240 }}>
                  <ResponsiveContainer>
                    <AreaChart data={orbResult.equity_curve} margin={{ top: 8, right: 12, bottom: 4, left: 4 }}>
                      <CartesianGrid stroke="var(--clr-border)" vertical={false} />
                      <ReferenceLine y={0} stroke="var(--clr-border-2)" />
                      <XAxis dataKey="date" tick={{ fontSize: 10 }} />
                      <YAxis tick={{ fontSize: 10 }} tickFormatter={v => `₹${v}`} />
                      <Tooltip formatter={v => [`₹${Number(v).toLocaleString('en-IN')}`, 'Net Equity']} />
                      <Area type="monotone" dataKey="equity" stroke="var(--clr-primary)" fill="rgba(22, 163, 74, 0.14)" strokeWidth={2} />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </section>

              {/* Session Trade Log */}
              <section className="card" style={{ padding: 0, overflow: 'hidden' }}>
                <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--clr-border)' }}>
                  <div className="card-title">Session-by-Session Historical Trades ({orbResult.trades.length})</div>
                </div>
                <div className="table-scroll">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Date / Window</th>
                        <th>Dir</th>
                        <th style={{ textAlign: 'right' }}>Entry → Exit</th>
                        <th style={{ textAlign: 'right' }}>Stop / Target</th>
                        <th>Exit Reason</th>
                        <th style={{ textAlign: 'right' }}>R</th>
                        <th style={{ textAlign: 'right' }}>Net P&amp;L</th>
                      </tr>
                    </thead>
                    <tbody>
                      {orbResult.trades.map((tr, i) => (
                        <tr key={i}>
                          <td>
                            <strong className="mono">{tr.date}</strong>
                            <div style={{ fontSize: 10.5, color: 'var(--clr-text-3)' }}>{tr.entry_time} → {tr.exit_time} IST</div>
                          </td>
                          <td><span className={`badge ${tr.direction === 'long' ? 'badge-green' : 'badge-red'}`} style={{ fontSize: 10 }}>{tr.direction.toUpperCase()}</span></td>
                          <td style={{ textAlign: 'right' }} className="mono">₹{tr.entry} → ₹{tr.exit_price}</td>
                          <td style={{ textAlign: 'right' }} className="mono">₹{tr.stop} / ₹{tr.target}</td>
                          <td style={{ fontSize: 12 }}>{tr.exit_reason}</td>
                          <td style={{ textAlign: 'right', fontWeight: 700, color: tr.r_multiple >= 0 ? 'var(--clr-green)' : 'var(--clr-red)' }} className="mono">
                            {tr.r_multiple >= 0 ? '+' : ''}{tr.r_multiple}R
                          </td>
                          <td style={{ textAlign: 'right', fontWeight: 700, color: tr.net_pnl >= 0 ? 'var(--clr-green)' : 'var(--clr-red)' }} className="mono">
                            {tr.net_pnl >= 0 ? '+' : '−'}₹{Math.abs(tr.net_pnl).toLocaleString('en-IN')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
        </div>
      )}
    </div>
  )
}

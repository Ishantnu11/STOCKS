import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Bell, BellOff, RefreshCw, Search, TrendingDown, TrendingUp, ArrowUpRight, ShieldAlert } from 'lucide-react'
import { useApp } from '../App'
import { API } from '../config'

const STATUS_BADGE = {
  IN_ZONE: { label: 'IN ZONE', bg: 'rgba(22, 163, 74, 0.16)', color: '#16a34a', border: 'rgba(22, 163, 74, 0.4)' },
  UNTESTED: { label: 'UNTESTED', bg: 'rgba(59, 130, 246, 0.14)', color: '#2563eb', border: 'rgba(59, 130, 246, 0.35)' },
  RETESTED_HELD: { label: 'RETESTED HELD', bg: 'rgba(217, 119, 6, 0.15)', color: '#d97706', border: 'rgba(217, 119, 6, 0.38)' },
  MITIGATED: { label: 'MITIGATED', bg: 'rgba(100, 116, 139, 0.14)', color: '#64748b', border: 'rgba(100, 116, 139, 0.3)' },
}

function fmtPrice(n) {
  if (n === undefined || n === null || Number.isNaN(Number(n))) return '—'
  return `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function fmtVol(v) {
  if (!v) return '0'
  if (v >= 1e7) return `${(v / 1e7).toFixed(2)}Cr`
  if (v >= 1e5) return `${(v / 1e5).toFixed(1)}L`
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`
  return String(v)
}

function playAlertChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext
    if (!AudioCtx) return
    const ctx = new AudioCtx()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(784, ctx.currentTime)
    osc.frequency.setValueAtTime(1046.5, ctx.currentTime + 0.09)
    gain.gain.setValueAtTime(0.06, ctx.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start()
    osc.stop(ctx.currentTime + 0.26)
  } catch (_) {}
}

// ─── SVG Intraday Candlestick + Order Block Zone + VWAP Chart ────────────────
function OrderBlockCandleChart({ stock }) {
  const candles = stock?.candles || []
  const vwapSeries = stock?.vwap_series || []
  const ob = stock?.primary_ob
  const plan = stock?.reference_plan

  if (!candles.length) {
    return (
      <div style={{ padding: 28, textAlign: 'center', color: 'var(--clr-text-3)', fontSize: 13 }}>
        No intraday 5m candles available for chart.
      </div>
    )
  }

  const W = 540
  const H = 220
  const padL = 8
  const padR = 62
  const padT = 14
  const padB = 24
  const plotW = W - padL - padR
  const plotH = H - padT - padB

  const prices = []
  candles.forEach(c => { prices.push(c.h, c.l) })
  if (ob) { prices.push(ob.top, ob.bot) }
  if (stock.poc) prices.push(stock.poc)
  if (stock.vwap) prices.push(stock.vwap)
  if (plan?.invalidation) prices.push(plan.invalidation)

  const minP = Math.min(...prices)
  const maxP = Math.max(...prices)
  const span = Math.max(maxP - minP, minP * 0.002 || 1)
  const lo = minP - span * 0.06
  const hi = maxP + span * 0.06
  const yOf = p => padT + ((hi - p) / (hi - lo)) * plotH
  const stepX = plotW / Math.max(1, candles.length)
  const barW = Math.max(2, Math.min(8, stepX * 0.65))

  const vwapPoints = vwapSeries
    .map((v, idx) => `${(padL + (idx + 0.5) * stepX).toFixed(1)},${yOf(v).toFixed(1)}`)
    .join(' ')

  const ticksY = [lo + (hi - lo) * 0.15, (lo + hi) / 2, hi - (hi - lo) * 0.15]

  return (
    <div style={{ width: '100%', overflow: 'hidden' }}>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto', display: 'block', background: 'var(--clr-surface-2)', borderRadius: 10, border: '1px solid var(--clr-border)' }}>
        {/* Horizontal Grid */}
        {ticksY.map((val, i) => {
          const y = yOf(val)
          return (
            <g key={i}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="var(--clr-border)" strokeDasharray="3 3" strokeWidth="1" />
              <text x={W - padR + 5} y={y + 3} fontSize="9.5" fill="var(--clr-text-3)" fontFamily="var(--font-mono)">
                {val.toFixed(1)}
              </text>
            </g>
          )
        })}

        {/* Primary Order Block Zone */}
        {ob && (
          <g>
            <rect
              x={padL}
              y={yOf(ob.top)}
              width={plotW}
              height={Math.max(3, yOf(ob.bot) - yOf(ob.top))}
              fill={ob.bull ? 'rgba(22, 163, 74, 0.16)' : 'rgba(220, 38, 38, 0.16)'}
              stroke={ob.bull ? '#16a34a' : '#dc2626'}
              strokeWidth="1"
              strokeDasharray="4 2"
            />
            <text x={padL + 6} y={Math.max(padT + 10, yOf(ob.top) - 3)} fontSize="9.5" fontWeight="700" fill={ob.bull ? '#16a34a' : '#dc2626'}>
              {ob.bull ? 'BULL OB' : 'BEAR OB'} ₹{ob.bot}–{ob.top}
            </text>
          </g>
        )}

        {/* Fair Value Gap */}
        {ob?.fvg && (
          <rect
            x={padL}
            y={yOf(ob.fvg.top)}
            width={plotW}
            height={Math.max(2, yOf(ob.fvg.bot) - yOf(ob.fvg.top))}
            fill="rgba(245, 158, 11, 0.14)"
          />
        )}

        {/* Reference Stop */}
        {plan?.invalidation && (
          <g>
            <line x1={padL} y1={yOf(plan.invalidation)} x2={W - padR} y2={yOf(plan.invalidation)} stroke="#ef4444" strokeDasharray="2 3" strokeWidth="1" />
            <text x={W - padR + 5} y={yOf(plan.invalidation) + 3} fontSize="9" fill="#ef4444" fontFamily="var(--font-mono)">
              SL {plan.invalidation.toFixed(1)}
            </text>
          </g>
        )}

        {/* POC */}
        {stock.poc > 0 && (
          <g>
            <line x1={padL} y1={yOf(stock.poc)} x2={W - padR} y2={yOf(stock.poc)} stroke="#f59e0b" strokeDasharray="5 3" strokeWidth="1.2" />
            <text x={W - padR + 5} y={yOf(stock.poc) + 3} fontSize="9" fontWeight="700" fill="#d97706" fontFamily="var(--font-mono)">
              POC {stock.poc.toFixed(1)}
            </text>
          </g>
        )}

        {/* Candlesticks */}
        {candles.map((c, idx) => {
          const cx = padL + (idx + 0.5) * stepX
          const up = c.c >= c.o
          const col = up ? '#16a34a' : '#dc2626'
          const bodyTop = yOf(Math.max(c.o, c.c))
          const bodyBot = yOf(Math.min(c.o, c.c))
          const bodyH = Math.max(1.5, bodyBot - bodyTop)
          return (
            <g key={idx}>
              <line x1={cx} y1={yOf(c.h)} x2={cx} y2={yOf(c.l)} stroke={col} strokeWidth="1.1" />
              <rect x={cx - barW / 2} y={bodyTop} width={barW} height={bodyH} fill={col} rx="0.8" />
            </g>
          )
        })}

        {/* VWAP Line */}
        {vwapSeries.length > 1 && (
          <polyline fill="none" stroke="#3b82f6" strokeWidth="1.6" strokeDasharray="4 2" points={vwapPoints} />
        )}

        {/* Current LTP Marker */}
        {stock.ltp > 0 && (
          <g>
            <line x1={padL} y1={yOf(stock.ltp)} x2={W - padR} y2={yOf(stock.ltp)} stroke="var(--clr-text-1)" strokeWidth="1" strokeDasharray="2 2" opacity="0.65" />
            <rect x={W - padR + 2} y={yOf(stock.ltp) - 8} width={56} height={15} rx="3" fill="var(--clr-text-1)" />
            <text x={W - padR + 6} y={yOf(stock.ltp) + 3} fontSize="9.5" fontWeight="700" fill="var(--clr-bg)" fontFamily="var(--font-mono)">
              {stock.ltp.toFixed(1)}
            </text>
          </g>
        )}

        {/* Time X Labels */}
        {candles.length > 2 && [0, Math.floor(candles.length / 2), candles.length - 1].map(idx => (
          <text key={idx} x={padL + (idx + 0.5) * stepX} y={H - 7} fontSize="9.5" textAnchor="middle" fill="var(--clr-text-3)" fontFamily="var(--font-mono)">
            {candles[idx]?.time || ''}
          </text>
        ))}
      </svg>
      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 8, fontSize: 11, color: 'var(--clr-text-3)' }}>
        <span><strong style={{ color: '#3b82f6' }}>--- VWAP</strong> ₹{stock.vwap}</span>
        <span><strong style={{ color: '#d97706' }}>--- POC</strong> ₹{stock.poc}</span>
        <span><strong>VA 70%</strong> ₹{stock.val}–₹{stock.vah}</span>
        {ob?.fvg && <span style={{ color: '#d97706' }}><strong>FVG</strong> ₹{ob.fvg.bot}–₹{ob.fvg.top}</span>}
      </div>
    </div>
  )
}

// ─── Volume-at-Price Order Block Tile Ladder (tredye-noti signature) ────────
function VolumeLadder({ stock }) {
  const ladder = stock?.ladder || []
  const ob = stock?.primary_ob
  const ltp = stock?.ltp || 0

  if (!ladder.length) return null

  return (
    <div style={{ marginTop: 14 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
        <span style={{ fontSize: 12, fontWeight: 700 }}>Volume-at-Price Ladder (5m Profile)</span>
        <span style={{ fontSize: 11, color: 'var(--clr-text-3)' }}>
          <span style={{ color: '#16a34a', fontWeight: 600 }}>Buy {stock.buy_pct?.toFixed(1)}%</span> · <span style={{ color: '#dc2626', fontWeight: 600 }}>Sell {(100 - (stock.buy_pct || 50)).toFixed(1)}%</span>
        </span>
      </div>
      <div style={{
        background: 'var(--clr-surface-2)',
        border: '1px solid var(--clr-border)',
        borderRadius: 10,
        padding: '8px 10px',
        maxHeight: 290,
        overflowY: 'auto',
      }}>
        {ladder.map((row, idx) => {
          const widthPct = Math.min(100, (row.ratio_avg / 3.5) * 100)
          const total = Math.max(1, row.buy_vol + row.sell_vol)
          const buyShare = (row.buy_vol / total) * widthPct
          const sellShare = (row.sell_vol / total) * widthPct
          const inOB = ob && row.high >= ob.bot && row.low <= ob.top
          const isLTP = ltp >= row.low && ltp <= row.high
          const obColor = ob?.bull ? 'rgba(22,163,74,0.12)' : 'rgba(220,38,38,0.12)'

          return (
            <div
              key={idx}
              title={`₹${row.low}–₹${row.high} | Vol: ${fmtVol(row.vol)} (${row.ratio_avg}x avg) | Buy: ${fmtVol(row.buy_vol)} | Sell: ${fmtVol(row.sell_vol)}`}
              style={{
                display: 'grid',
                gridTemplateColumns: '64px 1fr 54px',
                alignItems: 'center',
                gap: 6,
                padding: '1.5px 4px',
                borderRadius: 4,
                background: inOB ? obColor : (row.is_poc ? 'rgba(245, 158, 11, 0.12)' : 'transparent'),
                borderLeft: row.in_va ? '2px solid rgba(59, 130, 246, 0.7)' : '2px solid transparent',
                fontSize: 10.5,
                fontFamily: 'var(--font-mono)',
              }}
            >
              <span style={{ color: isLTP ? 'var(--clr-primary)' : 'var(--clr-text-3)', fontWeight: isLTP || row.is_poc ? 800 : 500 }}>
                {row.mid.toFixed(1)}
              </span>
              <div style={{ height: 9, background: 'rgba(148,163,184,0.12)', borderRadius: 3, overflow: 'hidden', display: 'flex' }}>
                {row.vol > 0 && (
                  <>
                    <div style={{ width: `${buyShare}%`, background: row.is_poc ? '#22c55e' : 'rgba(22, 163, 74, 0.85)', height: '100%' }} />
                    <div style={{ width: `${sellShare}%`, background: row.is_poc ? '#f87171' : 'rgba(220, 38, 38, 0.8)', height: '100%' }} />
                  </>
                )}
              </div>
              <span style={{ textAlign: 'right', fontSize: 9.5, fontWeight: 700, color: row.is_poc ? '#d97706' : (isLTP ? 'var(--clr-primary)' : 'var(--clr-text-3)') }}>
                {isLTP ? '◀ LTP' : row.is_poc ? 'POC' : (inOB ? 'OB' : (row.vol > 0 ? fmtVol(row.vol) : ''))}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

// ─── Main Order Block & Flow Terminal Page ───────────────────────────────────
export default function OrderBlockPage() {
  const { ticks, openStockModal } = useApp()
  const [snapshot, setSnapshot] = useState(null)
  const [loading, setLoading] = useState(true)
  const [sector, setSector] = useState('ALL')
  const [side, setSide] = useState('ALL')
  const [sort, setSort] = useState('SETUP_SCORE')
  const [selectedSymbol, setSelectedSymbol] = useState(null)
  const [customStock, setCustomStock] = useState(null)
  const [searchInput, setSearchInput] = useState('')
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState('')
  const [soundEnabled, setSoundEnabled] = useState(true)
  const [lastUpdated, setLastUpdated] = useState(null)
  const seenAlertIdsRef = useRef(new Set())

  const fetchSnapshot = async (force = false, silent = false) => {
    if (!silent) setLoading(true)
    try {
      const qs = new URLSearchParams({ sector, side, sort, ...(force ? { force: 'true' } : {}) })
      const res = await fetch(`${API}/api/orderblocks/snapshot?${qs}`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      setSnapshot(data)
      setLastUpdated(new Date())

      // Play chime if a brand new IN_ZONE alert appears and sound is on
      const alerts = data?.alerts || []
      let hasNewInZone = false
      alerts.forEach(a => {
        if (a.ob_status === 'IN_ZONE' && !seenAlertIdsRef.current.has(a.id)) {
          if (seenAlertIdsRef.current.size > 0) hasNewInZone = true
          seenAlertIdsRef.current.add(a.id)
        }
      })
      if (hasNewInZone && soundEnabled) {
        playAlertChime()
      }
    } catch (e) {
      console.error('OrderBlock snapshot error:', e)
    }
    if (!silent) setLoading(false)
  }

  useEffect(() => {
    fetchSnapshot(false, false)
    const timer = setInterval(() => fetchSnapshot(false, true), 15000)
    return () => clearInterval(timer)
  }, [sector, side, sort])

  // Overlay latest 4s live LTP from AppContext `ticks` onto displayed stocks cleanly
  const stocks = useMemo(() => {
    const base = snapshot?.stocks || []
    return base.map(s => {
      const tk = ticks?.[s.symbol]
      if (!tk || !(tk.price > 0)) return s
      const ob = s.primary_ob
      let distPct = ob?.dist_pct
      let status = ob?.status
      if (ob) {
        if (tk.price >= ob.bot && tk.price <= ob.top) {
          distPct = 0
          if (!ob.invalidated) status = 'IN_ZONE'
        } else if (tk.price > ob.top) {
          distPct = Number((((tk.price - ob.top) / tk.price) * 100).toFixed(3))
        } else {
          distPct = Number((((ob.bot - tk.price) / tk.price) * 100).toFixed(3))
        }
      }
      return {
        ...s,
        ltp: tk.price,
        chg_pct: tk.change_pct ?? s.chg_pct,
        primary_ob: ob ? { ...ob, dist_pct: distPct, status } : ob,
      }
    })
  }, [snapshot, ticks])

  const selectedStock = useMemo(() => {
    if (customStock && (!selectedSymbol || customStock.symbol === selectedSymbol)) {
      return customStock
    }
    const found = stocks.find(s => s.symbol === selectedSymbol)
    return found || stocks[0] || null
  }, [stocks, selectedSymbol, customStock])

  const handleInspectSearch = async (e) => {
    e.preventDefault()
    const sym = searchInput.trim().toUpperCase().replace('.NS', '').replace('.BO', '')
    if (!sym) return
    setSearching(true)
    setSearchError('')
    try {
      const res = await fetch(`${API}/api/orderblocks/stock/${encodeURIComponent(sym)}`)
      if (!res.ok) throw new Error(`No intraday data for ${sym}`)
      const detail = await res.json()
      setCustomStock(detail)
      setSelectedSymbol(detail.symbol)
    } catch (err) {
      setSearchError(err.message || 'Symbol lookup failed')
    }
    setSearching(false)
  }

  const meta = snapshot?.meta || {}
  const alerts = snapshot?.alerts || []
  const sectors = snapshot?.sectors || []
  const bullPct = meta.total_scanned ? Math.round((meta.bull_count / meta.total_scanned) * 100) : 50

  return (
    <div>
      {/* Page Header */}
      <div className="page-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1>Order Blocks &amp; Flow</h1>
          <p>
            NSE intraday Bullish/Bearish Order Blocks · 5-Signal Confluence (VWAP, POC, Buy%, CVD, Momentum) &amp; Volume Profile
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {lastUpdated && (
            <span className="badge badge-green" style={{ fontSize: 11 }}>
              <span className="live-dot" style={{ width: 6, height: 6 }} />
              LIVE · {lastUpdated.toLocaleTimeString('en-IN')}
            </span>
          )}
          <button
            className="btn btn-secondary btn-sm"
            onClick={() => setSoundEnabled(v => !v)}
            title={soundEnabled ? 'Mute OB reminder chime' : 'Enable OB reminder chime'}
          >
            {soundEnabled ? <Bell size={14} /> : <BellOff size={14} />}
            {soundEnabled ? 'Alerts On' : 'Muted'}
          </button>
          <button className="btn btn-secondary btn-sm" onClick={() => fetchSnapshot(true, false)} disabled={loading}>
            <RefreshCw size={14} className={loading ? 'spin' : ''} />
            Scan Now
          </button>
        </div>
      </div>

      {/* KPI Summary Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12, marginBottom: 18 }}>
        <div className="card" style={{ padding: '14px 16px' }}>
          <div style={{ fontSize: 11, color: 'var(--clr-text-3)', fontWeight: 600 }}>F&amp;O UNIVERSE FLOW SPLIT</div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginTop: 6 }}>
            <strong style={{ fontSize: 18, color: 'var(--clr-green)' }}>{meta.bull_count ?? 0} Bull</strong>
            <span style={{ fontSize: 12, color: 'var(--clr-text-3)' }}>{meta.total_scanned ?? 0} stocks</span>
            <strong style={{ fontSize: 18, color: 'var(--clr-red)' }}>{meta.bear_count ?? 0} Bear</strong>
          </div>
          <div className="breadth" style={{ marginTop: 8, height: 7 }}>
            <div className="adv" style={{ width: `${bullPct}%` }} />
            <div className="dec" style={{ width: `${100 - bullPct}%` }} />
          </div>
        </div>

        <div className="card" style={{ padding: '14px 16px' }}>
          <div style={{ fontSize: 11, color: 'var(--clr-text-3)', fontWeight: 600 }}>ACTIVE OB REMINDERS</div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginTop: 6 }}>
            <strong style={{ fontSize: 22 }}>{alerts.length}</strong>
            <span className="badge badge-green" style={{ fontSize: 11 }}>{meta.in_zone_count ?? 0} IN ZONE</span>
          </div>
          <div style={{ fontSize: 11, color: 'var(--clr-text-3)', marginTop: 4 }}>
            Within 0.65% of unmitigated OB + ≥3/5 confluence
          </div>
        </div>

        <div className="card" style={{ padding: '14px 16px' }}>
          <div style={{ fontSize: 11, color: 'var(--clr-text-3)', fontWeight: 600 }}>SESSION &amp; METHOD</div>
          <div style={{ fontSize: 16, fontWeight: 700, marginTop: 6 }}>{meta.session_date || 'Latest Session'}</div>
          <div style={{ fontSize: 11, color: 'var(--clr-text-3)', marginTop: 4 }}>
            5m candles · 1.8× ATR impulse break · 0.5× ATR stop
          </div>
        </div>
      </div>

      {/* Active Order Block Reminders Strip */}
      {alerts.length > 0 && (
        <div className="card" style={{ marginBottom: 18, padding: '14px 16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
            <div style={{ fontWeight: 700, fontSize: 14, display: 'flex', alignItems: 'center', gap: 6 }}>
              <ShieldAlert size={16} color="var(--clr-primary)" />
              Order-Block Reminders ({alerts.length})
            </div>
            <span style={{ fontSize: 11, color: 'var(--clr-text-3)' }}>Manual review alerts · Click any alert to inspect</span>
          </div>
          <div style={{ display: 'flex', gap: 10, overflowX: 'auto', paddingBottom: 4 }}>
            {alerts.slice(0, 8).map(a => {
              const isBull = a.side === 'BULL'
              return (
                <button
                  key={a.id}
                  onClick={() => { setCustomStock(null); setSelectedSymbol(a.symbol) }}
                  style={{
                    minWidth: 225,
                    textAlign: 'left',
                    background: 'var(--clr-surface-2)',
                    border: `1px solid ${a.ob_status === 'IN_ZONE' ? (isBull ? 'rgba(22,163,74,0.45)' : 'rgba(220,38,38,0.45)') : 'var(--clr-border)'}`,
                    borderRadius: 10,
                    padding: '10px 12px',
                    cursor: 'pointer',
                    color: 'inherit',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                    <strong style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}>{a.symbol}</strong>
                    <span className={`badge ${isBull ? 'badge-green' : 'badge-red'}`} style={{ fontSize: 10 }}>
                      {a.ob_status === 'IN_ZONE' ? 'IN ZONE' : `${a.dist_pct?.toFixed(2)}% away`}
                    </span>
                  </div>
                  <div style={{ fontSize: 12, fontFamily: 'var(--font-mono)', fontWeight: 600 }}>
                    {fmtPrice(a.ltp)} <span style={{ color: a.chg_pct >= 0 ? 'var(--clr-green)' : 'var(--clr-red)' }}>({a.chg_pct >= 0 ? '+' : ''}{a.chg_pct?.toFixed(2)}%)</span>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--clr-text-3)', marginTop: 4 }}>
                    OB: {a.zone_text} · Q:{a.quality} · {a.agree}/{a.n} signals
                  </div>
                </button>
              )
            })}
          </div>
        </div>
      )}

      {/* Sector Flow Pills */}
      {sectors.length > 0 && (
        <div style={{ display: 'flex', gap: 8, overflowX: 'auto', marginBottom: 16, paddingBottom: 4 }}>
          <button
            className={`tab-btn ${sector === 'ALL' ? 'active' : ''}`}
            onClick={() => setSector('ALL')}
            style={{ whiteSpace: 'nowrap' }}
          >
            All Sectors
          </button>
          {sectors.map(sec => (
            <button
              key={sec.sector}
              className={`tab-btn ${sector === sec.sector ? 'active' : ''}`}
              onClick={() => setSector(sec.sector === sector ? 'ALL' : sec.sector)}
              style={{ whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: 6 }}
            >
              <span>{sec.sector}</span>
              <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', color: sec.avg_chg_pct >= 0 ? 'var(--clr-green)' : 'var(--clr-red)' }}>
                {sec.avg_chg_pct >= 0 ? '+' : ''}{sec.avg_chg_pct}%
              </span>
            </button>
          ))}
        </div>
      )}

      {/* Controls Bar: Sort, Side & Custom Symbol Lookup */}
      <div className="card" style={{ padding: '12px 16px', marginBottom: 18, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <div className="tabs" style={{ marginBottom: 0 }}>
            {[
              { id: 'SETUP_SCORE', label: 'Setup Score (Flow + OB)' },
              { id: 'MAX_GAINS', label: 'Max Gains' },
              { id: 'STRONGEST_FLOW', label: 'Strongest Flow' },
            ].map(m => (
              <button key={m.id} className={`tab-btn ${sort === m.id ? 'active' : ''}`} onClick={() => setSort(m.id)}>
                {m.label}
              </button>
            ))}
          </div>

          <div className="tabs" style={{ marginBottom: 0 }}>
            {[
              { id: 'ALL', label: 'All' },
              { id: 'BULL', label: 'Bullish' },
              { id: 'BEAR', label: 'Bearish' },
            ].map(sOpt => (
              <button key={sOpt.id} className={`tab-btn ${side === sOpt.id ? 'active' : ''}`} onClick={() => setSide(sOpt.id)}>
                {sOpt.label}
              </button>
            ))}
          </div>
        </div>

        <form onSubmit={handleInspectSearch} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <div style={{ position: 'relative' }}>
            <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--clr-text-3)' }} />
            <input
              type="text"
              className="input"
              placeholder="Scan any NSE stock (e.g. SUZLON)"
              value={searchInput}
              onChange={e => setSearchInput(e.target.value)}
              style={{ paddingLeft: 30, height: 34, fontSize: 12.5, width: 215 }}
            />
          </div>
          <button className="btn btn-primary btn-sm" type="submit" disabled={searching}>
            {searching ? 'Scanning…' : 'Inspect OB'}
          </button>
        </form>
      </div>
      {searchError && <div style={{ color: 'var(--clr-red)', fontSize: 12, marginBottom: 12 }}>{searchError}</div>}

      {/* Main Terminal Workspace: Contenders Table + Live OB Inspector */}
      <div className="dash-grid" style={{ alignItems: 'start' }}>
        {/* Left Column: Ranked Order-Block Contenders */}
        <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
          <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--clr-border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <div style={{ fontWeight: 700, fontSize: 15 }}>Order-Flow Contenders ({stocks.length})</div>
              <div style={{ fontSize: 12, color: 'var(--clr-text-3)' }}>Click any row to view Volume Ladder, OB Zone &amp; Reference Levels</div>
            </div>
          </div>

          {loading && !stocks.length ? (
            <div style={{ padding: 20 }}>
              {[1, 2, 3, 4, 5, 6].map(i => <div key={i} className="skeleton" style={{ height: 42, marginBottom: 8 }} />)}
            </div>
          ) : (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Stock</th>
                    <th style={{ textAlign: 'right' }}>LTP / Chg</th>
                    <th>Flow (5)</th>
                    <th style={{ textAlign: 'right' }}>Setup</th>
                    <th>Actionable OB Zone</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {stocks.map(s => {
                    const isSelected = selectedStock?.symbol === s.symbol
                    const up = s.chg_pct >= 0
                    const ob = s.primary_ob
                    const stStyle = STATUS_BADGE[ob?.status] || STATUS_BADGE.MITIGATED
                    return (
                      <tr
                        key={s.symbol}
                        onClick={() => { setCustomStock(null); setSelectedSymbol(s.symbol) }}
                        style={{
                          cursor: 'pointer',
                          background: isSelected ? 'var(--clr-surface-2)' : undefined,
                          outline: isSelected ? '1px solid var(--clr-primary)' : undefined,
                        }}
                      >
                        <td>
                          <div style={{ fontWeight: 700, fontFamily: 'var(--font-mono)', fontSize: 12.5 }}>{s.symbol}</div>
                          <div style={{ fontSize: 10.5, color: 'var(--clr-text-3)' }}>{s.sector} · Buy {s.buy_pct?.toFixed(0)}%</div>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <div className="mono" style={{ fontWeight: 700, fontSize: 12.5 }}>{fmtPrice(s.ltp)}</div>
                          <div style={{ fontSize: 11, fontWeight: 600, color: up ? 'var(--clr-green)' : 'var(--clr-red)' }}>
                            {up ? '+' : ''}{s.chg_pct?.toFixed(2)}%
                          </div>
                        </td>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                            {(s.checks || []).map(c => (
                              <span
                                key={c.key}
                                title={`${c.label}: ${c.state}`}
                                style={{
                                  width: 7,
                                  height: 7,
                                  borderRadius: '50%',
                                  background: c.dir > 0 ? '#16a34a' : (c.dir < 0 ? '#dc2626' : '#94a3b8'),
                                  display: 'inline-block',
                                }}
                              />
                            ))}
                            <span style={{ fontSize: 11, fontWeight: 700, marginLeft: 4, color: s.side === 'BULL' ? 'var(--clr-green)' : (s.side === 'BEAR' ? 'var(--clr-red)' : 'var(--clr-text-3)') }}>
                              {s.agree}/{s.n}
                            </span>
                          </div>
                          <div style={{ fontSize: 10, color: 'var(--clr-text-3)', marginTop: 2 }}>
                            Str {s.strength_score}
                          </div>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <span className="mono" style={{ fontWeight: 800, fontSize: 13 }}>{s.setup_score}</span>
                        </td>
                        <td>
                          {ob ? (
                            <div>
                              <div className="mono" style={{ fontSize: 11.5, fontWeight: 700, color: ob.bull ? 'var(--clr-green)' : 'var(--clr-red)' }}>
                                {ob.bull ? 'BUY' : 'SELL'} ₹{ob.bot}–{ob.top}
                              </div>
                              <div style={{ fontSize: 10, color: 'var(--clr-text-3)' }}>
                                {ob.dist_pct === 0 ? 'At zone' : `${ob.dist_pct?.toFixed(2)}% away`} · Q:{ob.quality} · {ob.str}×
                              </div>
                            </div>
                          ) : (
                            <span style={{ fontSize: 11, color: 'var(--clr-text-3)' }}>No active OB</span>
                          )}
                        </td>
                        <td>
                          {ob ? (
                            <span style={{
                              fontSize: 10,
                              fontWeight: 700,
                              padding: '3px 7px',
                              borderRadius: 6,
                              background: stStyle.bg,
                              color: stStyle.color,
                              border: `1px solid ${stStyle.border}`,
                              whiteSpace: 'nowrap',
                            }}>
                              {stStyle.label}
                            </span>
                          ) : '—'}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Right Column: Deep Order-Block & Volume Ladder Inspector */}
        <div className="card" style={{ position: 'sticky', top: 72 }}>
          {selectedStock ? (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, marginBottom: 12 }}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <h2 style={{ margin: 0, fontSize: 19, fontFamily: 'var(--font-mono)' }}>{selectedStock.symbol}</h2>
                    <span className={`badge ${selectedStock.side === 'BULL' ? 'badge-green' : 'badge-red'}`}>
                      {selectedStock.side === 'BULL' ? <TrendingUp size={12} /> : <TrendingDown size={12} />}
                      {selectedStock.side} · {selectedStock.agree}/{selectedStock.n}
                    </span>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--clr-text-3)', marginTop: 2 }}>
                    {selectedStock.company_name} · {selectedStock.sector}
                  </div>
                </div>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => openStockModal(selectedStock.symbol)}
                  title="Open full AI Scorecard & Forecast"
                >
                  Scorecard <ArrowUpRight size={13} />
                </button>
              </div>

              <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 12 }}>
                <span className="mono" style={{ fontSize: 22, fontWeight: 800 }}>{fmtPrice(selectedStock.ltp)}</span>
                <span className={`badge ${selectedStock.chg_pct >= 0 ? 'badge-green' : 'badge-red'}`}>
                  {selectedStock.chg_pct >= 0 ? '+' : ''}{selectedStock.chg_pct?.toFixed(2)}%
                </span>
                <span style={{ fontSize: 11.5, color: 'var(--clr-text-3)', marginLeft: 'auto' }}>
                  Setup <strong>{selectedStock.setup_score}</strong>/100
                </span>
              </div>

              {/* Intraday Candlestick + OB Zone + VWAP/POC Chart */}
              <OrderBlockCandleChart stock={selectedStock} />

              {/* 5-Signal Confluence Pills */}
              <div style={{ marginTop: 14 }}>
                <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>5-Signal Flow Confluence (Strength {selectedStock.strength_score}/100)</div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {(selectedStock.checks || []).map(c => (
                    <span
                      key={c.key}
                      className={`badge ${c.dir > 0 ? 'badge-green' : (c.dir < 0 ? 'badge-red' : '')}`}
                      style={{ fontSize: 10.5 }}
                    >
                      {c.label}: {c.state}
                    </span>
                  ))}
                  <span className="badge" style={{ fontSize: 10.5 }}>
                    CVD Flow: {selectedStock.rupee_flow_cr >= 0 ? '+' : ''}₹{selectedStock.rupee_flow_cr} Cr
                  </span>
                </div>
              </div>

              {/* Reference Order-Block Plan & Quality Notes */}
              {selectedStock.reference_plan && (
                <div style={{
                  marginTop: 14,
                  padding: '10px 12px',
                  borderRadius: 10,
                  background: 'var(--clr-surface-2)',
                  border: '1px solid var(--clr-border)',
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <span style={{ fontSize: 12, fontWeight: 700 }}>{selectedStock.reference_plan.action}</span>
                    {selectedStock.primary_ob && (
                      <span style={{ fontSize: 11, fontWeight: 700 }}>
                        Quality {selectedStock.primary_ob.quality}/100
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, fontSize: 11.5 }}>
                    <div>
                      <div style={{ color: 'var(--clr-text-3)', fontSize: 10 }}>OB ZONE</div>
                      <strong className="mono">{selectedStock.reference_plan.zone_text}</strong>
                    </div>
                    <div>
                      <div style={{ color: 'var(--clr-text-3)', fontSize: 10 }}>REF STOP (0.5×ATR)</div>
                      <strong className="mono" style={{ color: 'var(--clr-red)' }}>{fmtPrice(selectedStock.reference_plan.invalidation)}</strong>
                    </div>
                    <div>
                      <div style={{ color: 'var(--clr-text-3)', fontSize: 10 }}>TARGET 1 / 2</div>
                      <strong className="mono" style={{ color: 'var(--clr-green)' }}>
                        ₹{selectedStock.reference_plan.target1} / ₹{selectedStock.reference_plan.target2}
                      </strong>
                    </div>
                  </div>
                  {selectedStock.primary_ob?.quality_notes?.length > 0 && (
                    <div style={{ fontSize: 10.5, color: '#d97706', marginTop: 6 }}>
                      Caution notes: {selectedStock.primary_ob.quality_notes.join(' · ')}
                    </div>
                  )}
                </div>
              )}

              {/* Volume-at-Price Ladder */}
              <VolumeLadder stock={selectedStock} />
            </>
          ) : (
            <div style={{ padding: 28, textAlign: 'center', color: 'var(--clr-text-3)' }}>
              Select any stock from the Order-Flow table to inspect its Order Blocks and Volume Profile.
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

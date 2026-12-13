import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  Activity,
  BarChart2,
  GitCompare,
  Layers,
  Moon,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Sun,
  Trash2,
  X,
} from 'lucide-react'
import { API } from '../config'
import { useApp } from '../App'
import { Chart, CHART_TYPES } from '../mws-charts/core/chart.js'
import { INDICATORS, INDICATOR_GROUPS, computeIndicator } from '../mws-charts/indicators/registry.js'
import { DrawingManager, DrawingStore } from '../mws-charts/drawings/manager.js'
import { TOOL_GROUPS } from '../mws-charts/drawings/tools.js'
import { TOOL_ICON } from '../mws-charts/drawings/icons.js'

const TIMEFRAMES = [
  { id: '1m', label: '1m' },
  { id: '5m', label: '5m' },
  { id: '15m', label: '15m' },
  { id: '1h', label: '1h' },
  { id: '1D', label: '1D' },
  { id: '1W', label: '1W' },
  { id: '1M', label: '1M' },
]

const QUICK_SYMBOLS = [
  { symbol: '^NSEI', label: 'NIFTY 50', tag: 'IDX' },
  { symbol: '^NSEBANK', label: 'BANK NIFTY', tag: 'IDX' },
  { symbol: '^BSESN', label: 'SENSEX', tag: 'IDX' },
  { symbol: 'RELIANCE', label: 'RELIANCE', tag: 'EQ' },
  { symbol: 'TCS', label: 'TCS', tag: 'EQ' },
  { symbol: 'HDFCBANK', label: 'HDFCBANK', tag: 'EQ' },
  { symbol: 'INFY', label: 'INFY', tag: 'EQ' },
  { symbol: 'ICICIBANK', label: 'ICICIBANK', tag: 'EQ' },
  { symbol: 'SBIN', label: 'SBIN', tag: 'EQ' },
  { symbol: 'BHARTIARTL', label: 'BHARTIARTL', tag: 'EQ' },
  { symbol: 'TATAMOTORS', label: 'TATAMOTORS', tag: 'EQ' },
  { symbol: 'ITC', label: 'ITC', tag: 'EQ' },
  { symbol: 'LT', label: 'LT', tag: 'EQ' },
  { symbol: 'AXISBANK', label: 'AXISBANK', tag: 'EQ' },
]

function loadSavedDrawings(sym) {
  try {
    const raw = localStorage.getItem(`mws_drawings_${sym}`)
    return raw ? JSON.parse(raw) : []
  } catch (_) {
    return []
  }
}

function saveDrawings(sym, items) {
  try {
    localStorage.setItem(`mws_drawings_${sym}`, JSON.stringify(items || []))
  } catch (_) {
    /* ignore storage quota errors */
  }
}

export default function ChartsPage() {
  return (
    <ChartErrorBoundary>
      <ChartsTerminal />
    </ChartErrorBoundary>
  )
}

class ChartErrorBoundary extends React.Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }
  static getDerivedStateFromError(error) {
    return { error }
  }
  render() {
    if (this.state.error) {
      return (
        <div className="card" style={{ padding: 24, borderColor: 'var(--clr-down)' }}>
          <h2 style={{ margin: '0 0 8px', color: 'var(--clr-down)' }}>Chart Failed to Initialize</h2>
          <p className="text-muted" style={{ fontSize: 13, marginBottom: 12 }}>
            {String(this.state.error?.message || this.state.error)}
          </p>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => this.setState({ error: null })}
          >
            Retry Chart
          </button>
        </div>
      )
    }
    return this.props.children
  }
}

function ChartsTerminal() {
  const { ticks, indices } = useApp()
  const [searchParams, setSearchParams] = useSearchParams()
  const initialSym = (searchParams.get('symbol') || 'RELIANCE').trim().toUpperCase()

  const [symbol, setSymbol] = useState(initialSym)
  const [symbolInput, setSymbolInput] = useState(initialSym)
  const [tf, setTf] = useState('5m')
  const [chartType, setChartType] = useState('candles')
  const [themeMode, setThemeMode] = useState('dark')
  const [logScale, setLogScale] = useState(false)
  const [showGrid, setShowGrid] = useState(true)

  const [meta, setMeta] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const [activeTool, setActiveTool] = useState('cross')
  const [openRailGroup, setOpenRailGroup] = useState(null)
  const [groupChoice, setGroupChoice] = useState(() => {
    const m = {}
    for (const g of TOOL_GROUPS) m[g.id] = g.items[0]?.id || 'cross'
    return m
  })
  const [drawingCount, setDrawingCount] = useState(0)

  const [showIndModal, setShowIndModal] = useState(false)
  const [indQuery, setIndQuery] = useState('')
  const [activeIndicators, setActiveIndicators] = useState([])

  const [showCompareModal, setShowCompareModal] = useState(false)
  const [compareInput, setCompareInput] = useState('HDFCBANK')
  const [compares, setCompares] = useState([])

  const [replayActive, setReplayActive] = useState(false)
  const [replayPlaying, setReplayPlaying] = useState(false)
  const [replayIdx, setReplayIdx] = useState(null)
  const [barCount, setBarCount] = useState(0)

  const stageRef = useRef(null)
  const chartRef = useRef(null)
  const dmRef = useRef(null)
  const storeRef = useRef(null)
  const lastBarsRef = useRef(null)

  // Keep symbol in sync if ?symbol=... changes
  useEffect(() => {
    const q = (searchParams.get('symbol') || '').trim().toUpperCase()
    if (q && q !== symbol) {
      setSymbol(q)
      setSymbolInput(q)
    }
  }, [searchParams])

  // Initialize Chart + DrawingManager once
  useEffect(() => {
    const el = stageRef.current
    if (!el) return

    const chart = new Chart(el, {
      settings: {
        theme: themeMode,
        type: chartType,
        showVolume: true,
        priceLine: true,
        countdown: true,
        watermark: true,
        grid: showGrid,
        gridV: showGrid,
        log: logScale,
      },
    })
    chart.computeFn = (def, bars, inputs, ctx) => computeIndicator(def.id, bars, inputs, ctx)

    const store = new DrawingStore(loadSavedDrawings(symbol))
    const dm = new DrawingManager(chart, store)
    dm.setTool('cross')

    const syncDrawingState = () => {
      const list = dm.items || store.list || []
      setDrawingCount(list.length)
      saveDrawings(chart.meta?.instrument?.key || symbol, store.list || [])
    }
    dm.on?.('commit', syncDrawingState)

    const syncIndicators = () => {
      const list = []
      for (const inst of chart.indicators.values()) {
        list.push({ id: inst.id, name: inst.def?.name || inst.def?.id, visible: inst.visible })
      }
      setActiveIndicators(list)
    }
    chart.on('change', syncIndicators)

    chart.on('legend', (act, id) => {
      if (act === 'remove') chart.removeIndicator(id)
      else if (act === 'toggle') {
        const inst = chart.indicators.get(id)
        if (inst) {
          inst.visible = !inst.visible
          chart.invalidate()
          chart.emit('change', 'indicators')
        }
      } else if (act === 'rmcompare') {
        chart.removeCompare(id)
        setCompares(prev => prev.filter(c => c !== id))
      } else if (act === 'symbol') {
        document.getElementById('mws-symbol-input')?.focus()
      }
    })

    // Sync right-click or escape back to cross tool
    const onToolChange = (t) => setActiveTool(t)
    dm.on?.('tool', onToolChange)

    chartRef.current = chart
    dmRef.current = dm
    storeRef.current = store

    // Default helpful indicators (EMA 20 + EMA 50)
    if (INDICATORS?.ema) {
      chart.addIndicator(INDICATORS.ema, { length: 20 })
      chart.addIndicator(INDICATORS.ema, { length: 50 }, { ma: { color: '#f59e0b' } })
    }
    syncIndicators()

    return () => {
      try { dm.destroy() } catch (_) {}
      try { chart.destroy() } catch (_) {}
      chartRef.current = null
      dmRef.current = null
      storeRef.current = null
    }
  }, [])

  // Apply Chart visual settings reactively
  useEffect(() => {
    const ch = chartRef.current
    if (!ch) return
    ch.settings.theme = themeMode
    ch.settings.logScale = logScale
    ch.settings.grid = showGrid
    ch.settings.gridV = showGrid
    if (ch.settings.type !== chartType) {
      ch.setType(chartType)
    } else {
      ch.invalidate()
    }
  }, [themeMode, chartType, logScale, showGrid])

  // Load OHLCV bars when symbol or timeframe changes
  const fetchBars = async (sym = symbol, timeframe = tf) => {
    setLoading(true)
    setError('')
    setReplayActive(false)
    setReplayPlaying(false)
    setReplayIdx(null)
    try {
      const res = await fetch(`${API}/api/charts/bars?symbol=${encodeURIComponent(sym)}&tf=${encodeURIComponent(timeframe)}`)
      const data = await res.json()
      if (!res.ok) throw new Error(data.detail || 'Failed to load chart data')
      if (!data.bars || !data.bars.time?.length) {
        throw new Error(`No OHLCV bars found for ${sym}`)
      }

      lastBarsRef.current = data.bars
      setMeta(data)
      setBarCount(data.bars.time.length)

      const ch = chartRef.current
      if (ch) {
        // Load saved drawings per symbol
        if (storeRef.current) {
          const saved = loadSavedDrawings(sym)
          storeRef.current.list = saved
          setDrawingCount(saved.length)
        }
        ch.setData(data.bars, {
          tf: data.tf,
          tfSec: data.tfSec,
          priceDec: 2,
          instrument: {
            key: data.symbol,
            display: data.symbol,
            name: data.name || data.symbol,
            exch: data.exchange || 'NSE',
            type: data.symbol.startsWith('^') ? 'IDX' : 'EQ',
          },
          reset: true,
          fit: true,
        })
      }
    } catch (err) {
      setError(err.message || 'Unable to fetch market bars')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchBars(symbol, tf)
  }, [symbol, tf])

  // Stream live ticks from AppContext into the latest bar via chart.upsertBar
  const liveQuote = useMemo(() => {
    if (symbol.startsWith('^')) {
      const mapName = { '^NSEI': 'NIFTY 50', '^NSEBANK': 'NIFTY BANK', '^BSESN': 'SENSEX' }[symbol]
      const idx = (indices || []).find(i => i.symbol === symbol || i.name?.toUpperCase() === mapName)
      return idx ? { price: idx.value, change: idx.change, pct: idx.change_pct } : null
    }
    const clean = symbol.replace('.NS', '').replace('.BO', '').toUpperCase()
    const t = ticks?.[clean]
    return t ? { price: t.price, change: t.change, pct: t.change_pct, volume: t.volume } : null
  }, [symbol, ticks, indices])

  useEffect(() => {
    const ch = chartRef.current
    const bars = lastBarsRef.current
    if (!ch || !bars || !bars.time?.length || !liveQuote?.price || replayActive) return

    const lastIdx = bars.time.length - 1
    const lastTime = bars.time[lastIdx]
    const tfSec = meta?.tfSec || 300
    const nowSec = Math.floor(Date.now() / 1000)
    const bucket = Math.floor(nowSec / tfSec) * tfSec
    const targetTime = bucket > lastTime ? bucket : lastTime
    const px = Number(liveQuote.price)

    if (!isFinite(px) || px <= 0) return

    if (targetTime === lastTime) {
      ch.upsertBar({
        time: lastTime,
        open: bars.open[lastIdx],
        high: Math.max(bars.high[lastIdx], px),
        low: Math.min(bars.low[lastIdx], px),
        close: px,
        volume: bars.volume[lastIdx],
      })
    } else {
      const prevClose = bars.close[lastIdx]
      ch.upsertBar({
        time: targetTime,
        open: prevClose,
        high: Math.max(prevClose, px),
        low: Math.min(prevClose, px),
        close: px,
        volume: 0,
      })
    }
  }, [liveQuote?.price])

  // Bar Replay stepper
  useEffect(() => {
    const ch = chartRef.current
    if (!ch) return
    if (!replayActive || replayIdx == null) {
      ch.setReplay(null)
      return
    }
    ch.setReplay(replayIdx)
  }, [replayActive, replayIdx])

  useEffect(() => {
    if (!replayActive || !replayPlaying) return
    const timer = setInterval(() => {
      setReplayIdx(prev => {
        if (prev == null || prev >= barCount - 1) {
          setReplayPlaying(false)
          return barCount - 1
        }
        return prev + 1
      })
    }, 450)
    return () => clearInterval(timer)
  }, [replayActive, replayPlaying, barCount])

  const selectSymbol = (next) => {
    const clean = (next || '').trim().toUpperCase()
    if (!clean) return
    setSymbol(clean)
    setSymbolInput(clean)
    setSearchParams({ symbol: clean })
  }

  const selectTool = (toolId) => {
    setActiveTool(toolId)
    setOpenRailGroup(null)
    if (dmRef.current) dmRef.current.setTool(toolId)
  }

  const handleAddIndicator = (def) => {
    const ch = chartRef.current
    if (!ch) return
    ch.addIndicator(def)
    setShowIndModal(false)
  }

  const handleRemoveIndicator = (instId) => {
    const ch = chartRef.current
    if (!ch) return
    ch.removeIndicator(instId)
  }

  const handleAddCompare = async (e) => {
    e?.preventDefault()
    const compSym = compareInput.trim().toUpperCase()
    if (!compSym || compSym === symbol || !chartRef.current) return
    try {
      const res = await fetch(`${API}/api/charts/bars?symbol=${encodeURIComponent(compSym)}&tf=${encodeURIComponent(tf)}`)
      const data = await res.json()
      if (!res.ok || !data.bars?.time?.length) throw new Error(data.detail || 'No comparison bars')
      chartRef.current.addCompare(data.symbol, data.symbol, data.bars)
      setCompares(prev => (prev.includes(data.symbol) ? prev : [...prev, data.symbol]))
      setShowCompareModal(false)
    } catch (err) {
      setError(err.message || 'Compare failed')
    }
  }

  const filteredIndicators = useMemo(() => {
    const q = indQuery.trim().toLowerCase()
    return Object.values(INDICATORS).filter(ind => {
      if (!q) return true
      return (
        ind.name.toLowerCase().includes(q) ||
        ind.id.toLowerCase().includes(q) ||
        (ind.group || '').toLowerCase().includes(q)
      )
    })
  }, [indQuery])

  const displayLtp = liveQuote?.price ?? meta?.ltp
  const displayChg = liveQuote?.change ?? meta?.change ?? 0
  const displayPct = liveQuote?.pct ?? meta?.change_pct ?? 0
  const isUp = displayChg >= 0

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Header summary */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1 style={{ fontSize: 24, fontWeight: 700, margin: 0 }}>
            Pro Charts
          </h1>
          <p className="text-muted" style={{ fontSize: 13, marginTop: 4 }}>
            Interactive TradingView-style multi-pane NSE &amp; BSE charting with drawings, Fibonacci, Gann, comparisons, and bar replay.
          </p>
        </div>

        {/* Quick watch pills */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {QUICK_SYMBOLS.slice(0, 8).map(q => (
            <button
              key={q.symbol}
              type="button"
              onClick={() => selectSymbol(q.symbol)}
              className={`btn btn-sm ${symbol === q.symbol ? 'btn-primary' : 'btn-ghost'}`}
              style={{ fontSize: 11.5, padding: '4px 10px' }}
            >
              {q.label}
            </button>
          ))}
        </div>
      </div>

      {/* Main MWS Terminal Shell */}
      <div className="mws-terminal" data-theme={themeMode}>
        {/* Top TradingView-style Bar */}
        <div className="mws-topbar">
          {/* Symbol Search Form */}
          <form
            onSubmit={e => {
              e.preventDefault()
              selectSymbol(symbolInput)
            }}
            style={{ display: 'flex', alignItems: 'center', gap: 4 }}
          >
            <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
              <Search size={13} style={{ position: 'absolute', left: 8, color: 'var(--muted)' }} />
              <input
                id="mws-symbol-input"
                value={symbolInput}
                onChange={e => setSymbolInput(e.target.value.toUpperCase())}
                placeholder="RELIANCE / ^NSEI"
                list="mws-quick-syms"
                style={{
                  width: 126,
                  height: 28,
                  paddingLeft: 26,
                  paddingRight: 8,
                  borderRadius: 6,
                  border: '1px solid var(--border)',
                  background: 'var(--bg3)',
                  color: 'var(--text-strong)',
                  fontSize: 12,
                  fontWeight: 600,
                }}
              />
              <datalist id="mws-quick-syms">
                {QUICK_SYMBOLS.map(s => (
                  <option key={s.symbol} value={s.symbol}>{s.label}</option>
                ))}
              </datalist>
            </div>
            <button type="submit" className="mws-btn mws-btn-solid" title="Load symbol">Go</button>
          </form>

          {/* Live Price Pill */}
          {displayLtp != null && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 6px' }}>
              <span style={{ fontWeight: 700, fontSize: 13, color: 'var(--text-strong)', fontVariantNumeric: 'tabular-nums' }}>
                ₹{Number(displayLtp).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </span>
              <span
                style={{
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: isUp ? 'var(--up)' : 'var(--down)',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {isUp ? '+' : ''}{Number(displayChg).toFixed(2)} ({isUp ? '+' : ''}{Number(displayPct).toFixed(2)}%)
              </span>
            </div>
          )}

          <div className="mws-sep" />

          {/* Timeframes */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
            {TIMEFRAMES.map(t => (
              <button
                key={t.id}
                type="button"
                className={`mws-btn ${tf === t.id ? 'active' : ''}`}
                onClick={() => setTf(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="mws-sep" />

          {/* Chart Type Selector */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <BarChart2 size={14} style={{ color: 'var(--muted)' }} />
            <select
              value={chartType}
              onChange={e => setChartType(e.target.value)}
              title="Chart style"
              style={{
                height: 28,
                padding: '0 6px',
                borderRadius: 6,
                border: '1px solid var(--border)',
                background: 'var(--bg3)',
                color: 'var(--text)',
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              {CHART_TYPES.filter(t => !t.disabled).map(t => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
          </div>

          <div className="mws-sep" />

          {/* Indicators */}
          <button type="button" className="mws-btn" onClick={() => setShowIndModal(true)}>
            <Activity size={14} /> Indicators ({activeIndicators.length})
          </button>

          {/* Compare */}
          <button type="button" className="mws-btn" onClick={() => setShowCompareModal(true)}>
            <GitCompare size={14} /> Compare{compares.length ? ` (${compares.length})` : ''}
          </button>

          {/* Bar Replay */}
          <button
            type="button"
            className={`mws-btn ${replayActive ? 'active' : ''}`}
            onClick={() => {
              if (replayActive) {
                setReplayActive(false)
                setReplayPlaying(false)
                setReplayIdx(null)
              } else if (barCount > 10) {
                setReplayIdx(Math.max(10, Math.floor(barCount * 0.65)))
                setReplayActive(true)
              }
            }}
            title="Toggle Bar Replay"
          >
            <Layers size={14} /> Replay
          </button>

          {replayActive && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 2, background: 'var(--bg3)', padding: '2px 4px', borderRadius: 6 }}>
              <button
                type="button"
                className="mws-btn"
                onClick={() => setReplayIdx(i => Math.max(5, (i || 10) - 1))}
                title="Previous bar"
              >
                <SkipBack size={13} />
              </button>
              <button
                type="button"
                className="mws-btn active"
                onClick={() => setReplayPlaying(p => !p)}
                title={replayPlaying ? 'Pause' : 'Play'}
              >
                {replayPlaying ? <Pause size={13} /> : <Play size={13} />}
              </button>
              <button
                type="button"
                className="mws-btn"
                onClick={() => setReplayIdx(i => Math.min(barCount - 1, (i || 10) + 1))}
                title="Next bar"
              >
                <SkipForward size={13} />
              </button>
              <span style={{ fontSize: 11, color: 'var(--muted)', padding: '0 4px' }}>
                {replayIdx}/{barCount}
              </span>
            </div>
          )}

          <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 4 }}>
            <button
              type="button"
              className={`mws-btn ${logScale ? 'active' : ''}`}
              onClick={() => setLogScale(v => !v)}
              title="Logarithmic price scale"
            >
              Log
            </button>
            <button
              type="button"
              className={`mws-btn ${showGrid ? 'active' : ''}`}
              onClick={() => setShowGrid(v => !v)}
              title="Toggle chart grid"
            >
              Grid
            </button>
            <button
              type="button"
              className="mws-btn"
              onClick={() => {
                chartRef.current?.resetScales()
                chartRef.current?.fit()
              }}
              title="Auto-fit chart"
            >
              <RotateCcw size={13} /> Fit
            </button>
            <button
              type="button"
              className="mws-btn"
              onClick={() => fetchBars(symbol, tf)}
              title="Reload live bars"
            >
              <RefreshCw size={13} className={loading ? 'spin' : ''} />
            </button>
            <button
              type="button"
              className="mws-btn"
              onClick={() => setThemeMode(m => (m === 'dark' ? 'light' : 'dark'))}
              title="Toggle chart theme"
            >
              {themeMode === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
            </button>
          </div>
        </div>

        {/* Chart Workspace: Left Drawing Rail + Canvas Stage */}
        <div className="mws-body" onClick={() => openRailGroup && setOpenRailGroup(null)}>
          {/* Left Drawing Toolbar */}
          <div className="mws-rail" onClick={e => e.stopPropagation()}>
            {TOOL_GROUPS.map(grp => {
              const chosenId = groupChoice[grp.id] || grp.items[0]?.id
              const isGrpActive = grp.items.some(it => it.id === activeTool)
              return (
                <button
                  key={grp.id}
                  type="button"
                  className={`mws-rail-btn ${isGrpActive ? 'active' : ''}`}
                  title={`${grp.name} (click to select / open tools)`}
                  onClick={() => {
                    selectTool(chosenId)
                    setOpenRailGroup(cur => (cur === grp.id ? null : grp.id))
                  }}
                  dangerouslySetInnerHTML={{ __html: TOOL_ICON[chosenId] || TOOL_ICON.cross || '' }}
                />
              )
            })}

            <div style={{ width: 24, height: 1, background: 'var(--border)', margin: '4px 0' }} />

            <button
              type="button"
              className="mws-rail-btn"
              title={`Clear all drawings (${drawingCount})`}
              onClick={() => {
                if (!dmRef.current) return
                dmRef.current.removeAll?.(true)
                saveDrawings(symbol, storeRef.current?.list || [])
                setDrawingCount((dmRef.current.items || []).length)
                chartRef.current?.invalidate()
              }}
            >
              <Trash2 size={15} />
            </button>

            {/* Flyout for active tool group */}
            {openRailGroup && (() => {
              const grp = TOOL_GROUPS.find(g => g.id === openRailGroup)
              if (!grp) return null
              return (
                <div className="mws-flyout">
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', padding: '4px 8px 6px', textTransform: 'uppercase' }}>
                    {grp.name}
                  </div>
                  {grp.items.map(item => (
                    <button
                      key={item.id}
                      type="button"
                      className={`mws-flyout-item ${activeTool === item.id ? 'active' : ''}`}
                      onClick={() => {
                        setGroupChoice(prev => ({ ...prev, [grp.id]: item.id }))
                        selectTool(item.id)
                      }}
                    >
                      <span
                        style={{ display: 'inline-flex', width: 20, height: 20, alignItems: 'center', justifyContent: 'center' }}
                        dangerouslySetInnerHTML={{ __html: TOOL_ICON[item.id] || '' }}
                      />
                      <span style={{ flex: 1 }}>{item.name}</span>
                      {item.key && <span style={{ fontSize: 10, color: 'var(--muted)' }}>{item.key}</span>}
                    </button>
                  ))}
                </div>
              )
            })()}
          </div>

          {/* HTML5 Canvas Root Container */}
          <div className="mws-stage">
            <div ref={stageRef} style={{ position: 'absolute', inset: 0 }} />

            {loading && (
              <div
                style={{
                  position: 'absolute',
                  top: 12,
                  right: 88,
                  zIndex: 12,
                  padding: '4px 10px',
                  borderRadius: 6,
                  background: 'var(--bg2)',
                  border: '1px solid var(--border)',
                  fontSize: 11.5,
                  color: 'var(--muted)',
                }}
              >
                Loading {symbol} ({tf})…
              </div>
            )}

            {error && (
              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  zIndex: 15,
                  pointerEvents: 'none',
                }}
              >
                <div
                  style={{
                    pointerEvents: 'auto',
                    background: 'var(--bg2)',
                    border: '1px solid var(--down)',
                    padding: '14px 18px',
                    borderRadius: 10,
                    maxWidth: 380,
                    textAlign: 'center',
                  }}
                >
                  <div style={{ fontWeight: 600, marginBottom: 4, color: 'var(--down)' }}>Chart Data Unavailable</div>
                  <div style={{ fontSize: 12.5, color: 'var(--muted)', marginBottom: 10 }}>{error}</div>
                  <button type="button" className="mws-btn mws-btn-solid active" onClick={() => fetchBars(symbol, tf)}>
                    Retry Fetch
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Bottom Active Indicators & Shortcuts Strip */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
            padding: '6px 12px',
            background: 'var(--bg2)',
            borderTop: '1px solid var(--border)',
            fontSize: 11.5,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
            <span style={{ color: 'var(--muted)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <SlidersHorizontal size={12} /> Studies:
            </span>
            {activeIndicators.length === 0 ? (
              <span style={{ color: 'var(--muted)' }}>None (click Indicators to add)</span>
            ) : (
              activeIndicators.map(ind => (
                <span
                  key={ind.id}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '2px 7px',
                    borderRadius: 5,
                    background: 'var(--bg3)',
                    border: '1px solid var(--border)',
                    color: 'var(--text)',
                  }}
                >
                  {ind.name}
                  <button
                    type="button"
                    onClick={() => handleRemoveIndicator(ind.id)}
                    style={{ background: 'none', border: 'none', color: 'var(--muted)', cursor: 'pointer', padding: 0, display: 'inline-flex' }}
                    title="Remove indicator"
                  >
                    <X size={12} />
                  </button>
                </span>
              ))
            )}
          </div>
          <div style={{ color: 'var(--muted)' }}>
            Scroll: Zoom · Drag: Pan · Double-click axis: Reset · Drawings saved per symbol ({drawingCount})
          </div>
        </div>
      </div>

      {/* Indicators Picker Modal */}
      {showIndModal && (
        <div className="mws-modal-backdrop" onClick={() => setShowIndModal(false)}>
          <div className="mws-modal" onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', borderBottom: '1px solid var(--border)' }}>
              <div style={{ fontWeight: 700, fontSize: 15 }}>Technical Indicators ({Object.keys(INDICATORS).length})</div>
              <button type="button" className="mws-btn" onClick={() => setShowIndModal(false)}><X size={16} /></button>
            </div>
            <div style={{ padding: '10px 16px', borderBottom: '1px solid var(--border)' }}>
              <input
                autoFocus
                value={indQuery}
                onChange={e => setIndQuery(e.target.value)}
                placeholder="Search RSI, MACD, Supertrend, VWAP, Ichimoku, Bollinger..."
                style={{
                  width: '100%',
                  padding: '8px 12px',
                  borderRadius: 8,
                  border: '1px solid var(--border2)',
                  background: 'var(--bg3, #22283a)',
                  color: 'var(--text-strong, #fff)',
                  fontSize: 13,
                }}
              />
            </div>
            <div style={{ overflowY: 'auto', padding: '8px 12px', display: 'flex', flexDirection: 'column', gap: 4 }}>
              {(INDICATOR_GROUPS || []).map(grp => {
                const items = filteredIndicators.filter(ind => (ind.group || 'Other') === grp)
                if (!items.length) return null
                return (
                  <div key={grp} style={{ marginBottom: 8 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', padding: '4px 6px', textTransform: 'uppercase' }}>
                      {grp}
                    </div>
                    {items.map(ind => (
                      <button
                        key={ind.id}
                        type="button"
                        onClick={() => handleAddIndicator(ind)}
                        style={{
                          width: '100%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '7px 10px',
                          border: 'none',
                          borderRadius: 6,
                          background: 'transparent',
                          color: 'var(--text, #d1d4dc)',
                          cursor: 'pointer',
                          textAlign: 'left',
                          fontSize: 13,
                        }}
                        onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg3, #22283a)')}
                        onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
                      >
                        <span>{ind.name}</span>
                        <span style={{ fontSize: 11, color: 'var(--muted)' }}>
                          {ind.overlay ? 'Price Overlay' : 'Sub-pane'}
                        </span>
                      </button>
                    ))}
                  </div>
                )
              })}
              {/* Any ungrouped indicators fallback */}
              {(() => {
                const known = new Set(INDICATOR_GROUPS || [])
                const extra = filteredIndicators.filter(ind => !known.has(ind.group || 'Other'))
                if (!extra.length) return null
                return extra.map(ind => (
                  <button
                    key={ind.id}
                    type="button"
                    onClick={() => handleAddIndicator(ind)}
                    style={{
                      width: '100%',
                      display: 'flex',
                      justifyContent: 'space-between',
                      padding: '7px 10px',
                      border: 'none',
                      borderRadius: 6,
                      background: 'transparent',
                      color: 'var(--text, #d1d4dc)',
                      cursor: 'pointer',
                      fontSize: 13,
                    }}
                  >
                    <span>{ind.name}</span>
                    <span style={{ fontSize: 11, color: 'var(--muted)' }}>{ind.overlay ? 'Overlay' : 'Sub-pane'}</span>
                  </button>
                ))
              })()}
            </div>
          </div>
        </div>
      )}

      {/* Compare Symbol Modal */}
      {showCompareModal && (
        <div className="mws-modal-backdrop" onClick={() => setShowCompareModal(false)}>
          <div className="mws-modal" style={{ maxWidth: 400 }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', borderBottom: '1px solid var(--border)' }}>
              <div style={{ fontWeight: 700, fontSize: 15 }}>Compare Symbol (%)</div>
              <button type="button" className="mws-btn" onClick={() => setShowCompareModal(false)}><X size={16} /></button>
            </div>
            <form onSubmit={handleAddCompare} style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
                Overlay another stock or index normalized to {symbol}&apos;s price scale:
              </div>
              <input
                autoFocus
                value={compareInput}
                onChange={e => setCompareInput(e.target.value.toUpperCase())}
                placeholder="e.g. ^NSEI, TCS, ICICIBANK"
                style={{
                  padding: '8px 12px',
                  borderRadius: 8,
                  border: '1px solid var(--border2)',
                  background: 'var(--bg3, #22283a)',
                  color: 'var(--text-strong, #fff)',
                  fontSize: 13,
                }}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="mws-btn" onClick={() => setShowCompareModal(false)}>Cancel</button>
                <button type="submit" className="mws-btn mws-btn-solid active">Add Comparison</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}

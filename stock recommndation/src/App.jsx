import React, { createContext, useContext, useState, useEffect, useRef } from 'react'
import { Routes, Route, useNavigate, useLocation } from 'react-router-dom'
import QuizPage from './pages/QuizPage'
import PortfolioPage from './pages/PortfolioPage'
import RecommendationsPage from './pages/RecommendationsPage'
import LiveFeedPage from './pages/LiveFeedPage'
import HomePage from './pages/HomePage'
import WatchlistPage from './pages/WatchlistPage'
import OrderBlockPage from './pages/OrderBlockPage'
import TickertapeStockModal from './components/TickertapeStockModal'
import AIConfigModal from './components/AIConfigModal'
import { API, getWsUrl } from './config'
import { LayoutDashboard, Activity, Layers, Sparkles, BriefcaseBusiness, Eye, Brain, Menu, Bot } from 'lucide-react'

// ─── Global Context ──────────────────────────────────────────────────────────
export const AppContext = createContext(null)

export function useApp() { return useContext(AppContext) }

// ─── Live Tick Store (WebSocket + HTTP Serverless Fallback) ───────────────────
function useTickFeed() {
  const [ticks, setTicks] = useState({})
  const [indices, setIndices] = useState([])
  const [lastTickAt, setLastTickAt] = useState(null)
  const [wsStatus, setWsStatus] = useState('connecting') // 'connected' | 'connecting' | 'disconnected'
  const wsRef = useRef(null)
  const reconnectTimer = useRef(null)
  const pollTimer = useRef(null)

  useEffect(() => {
    let active = true
    const wsUrl = getWsUrl()

    const applyPayload = (msg) => {
      if (!active || !msg) return
      let updated = false
      if (Array.isArray(msg.data) && msg.data.length > 0) {
        setTicks(prev => {
          const next = { ...prev }
          msg.data.forEach(t => { if (t?.symbol) next[t.symbol] = t })
          return next
        })
        updated = true
      }
      if (Array.isArray(msg.indices) && msg.indices.length > 0) {
        setIndices(msg.indices)
        updated = true
      }
      if (updated) {
        setLastTickAt(Date.now())
        setWsStatus('connected')
      }
    }

    const fetchHttpTicks = async () => {
      try {
        const res = await fetch(`${API}/api/market/live-ticks`)
        if (!res.ok) return
        const msg = await res.json()
        applyPayload(msg)
      } catch (_) {
        if (active && (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN)) {
          setWsStatus('disconnected')
        }
      }
    }

    const startPolling = () => {
      if (pollTimer.current) return
      pollTimer.current = setInterval(fetchHttpTicks, 4000)
    }

    const stopPolling = () => {
      if (pollTimer.current) {
        clearInterval(pollTimer.current)
        pollTimer.current = null
      }
    }

    // Immediate HTTP fetch so prices & indices populate right away on initial load
    fetchHttpTicks()

    if (!wsUrl) {
      // Vercel / serverless mode: use HTTP live-tick polling
      startPolling()
      return () => {
        active = false
        stopPolling()
      }
    }

    function connect() {
      if (!active) return
      setWsStatus(prev => (prev === 'connected' ? 'connected' : 'connecting'))
      try {
        const ws = new WebSocket(wsUrl)
        wsRef.current = ws

        ws.onopen = () => {
          if (!active) return
          setWsStatus('connected')
          stopPolling()
        }

        ws.onmessage = (e) => {
          const msg = JSON.parse(e.data)
          if (msg.type === 'tick') {
            applyPayload(msg)
          }
        }

        ws.onclose = () => {
          if (!active) return
          startPolling()
          reconnectTimer.current = setTimeout(connect, 5000)
        }

        ws.onerror = () => ws.close()
      } catch (_) {
        startPolling()
        setWsStatus('disconnected')
      }
    }

    connect()
    return () => {
      active = false
      stopPolling()
      if (wsRef.current) wsRef.current.close()
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current)
    }
  }, [])

  return { ticks, indices, lastTickAt, wsStatus }
}

// ─── Navigation ───────────────────────────────────────────────────────────────
const NAV_ITEMS = [
  { path: '/', icon: LayoutDashboard, label: 'Dashboard', short: 'Home' },
  { path: '/live', icon: Activity, label: 'Live market', short: 'Market' },
  { path: '/orderblocks', icon: Layers, label: 'Order blocks', short: 'OB Flow' },
  { path: '/recommendations', icon: Sparkles, label: 'AI picks', short: 'Picks' },
  { path: '/portfolio', icon: BriefcaseBusiness, label: 'My portfolio', short: 'Portfolio' },
  { path: '/watchlist', icon: Eye, label: 'Watchlist', short: 'Watchlist' },
  { path: '/quiz', icon: Brain, label: 'Risk profile', short: 'Risk' },
]

const STATUS_TEXT = {
  connected: 'Live NSE feed connected',
  connecting: 'Connecting to live feed…',
  disconnected: 'Live feed offline — retrying',
}

function Sidebar({ ticks, wsStatus, open, onClose }) {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const { openStockModal } = useApp() || {}
  const tickArr = Object.values(ticks).slice(0, 8)
  const go = (path) => { navigate(path); onClose() }

  return (
    <>
      <div className={`rail-scrim ${open ? 'open' : ''}`} onClick={onClose} />
      <aside className={`sidebar ${open ? 'open' : ''}`} aria-label="Main navigation">
        <div className="sidebar-logo">
          <div className="logo-mark">
            <div className="logo-icon">₹</div>
            <div>
              <div className="logo-text">IndiaStocks AI</div>
              <div className="logo-sub">Your market co-pilot</div>
            </div>
          </div>
        </div>

        <nav className="sidebar-nav">
          <div className="nav-group">
            {NAV_ITEMS.map(item => {
              const Icon = item.icon
              const active = pathname === item.path
              return (
                <button
                  key={item.path}
                  className={`nav-item ${active ? 'active' : ''}`}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => go(item.path)}
                >
                  <span className="nav-icon"><Icon size={18} strokeWidth={2} /></span>
                  {item.label}
                </button>
              )
            })}
          </div>

          {tickArr.length > 0 && (
            <div className="nav-group">
              <div className="nav-label">
                <span>Watching</span>
                <button onClick={() => go('/watchlist')}>Edit</button>
              </div>
              {tickArr.map(t => (
                <button key={t.symbol} className="rail-tick" onClick={() => { openStockModal(t.symbol); onClose() }}>
                  <span className="sym">{t.symbol}</span>
                  <span className={t.change_pct >= 0 ? 'up' : 'dn'}>
                    {t.change_pct >= 0 ? '+' : ''}{t.change_pct?.toFixed(2)}%
                  </span>
                </button>
              ))}
            </div>
          )}
        </nav>

        <div className="sidebar-footer">
          <div className={`live-badge ${wsStatus}`}>
            <div className="live-dot" />
            {STATUS_TEXT[wsStatus] || STATUS_TEXT.disconnected}
          </div>
        </div>
      </aside>
    </>
  )
}

function BottomNav() {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  return (
    <nav className="bottom-nav" aria-label="Quick navigation">
      {NAV_ITEMS.slice(0, 5).map(item => {
        const Icon = item.icon
        return (
          <button key={item.path} className={pathname === item.path ? 'active' : ''} onClick={() => navigate(item.path)}>
            <Icon size={20} strokeWidth={2} />
            {item.short}
          </button>
        )
      })}
    </nav>
  )
}

const TICKER_INDEX_NAMES = { NSEI: 'NIFTY 50', BSESN: 'SENSEX', NSEBANK: 'BANK NIFTY' }

// ─── Top bar with ticker tape ─────────────────────────────────────────────────
function TickerTape({ ticks, indices, wsStatus, onSelectStock, onSelectIndex, onOpenAiConfig, onOpenMenu }) {
  const idxItems = (indices || []).map(idx => ({ ...idx, _isIndex: true, symbol: idx.symbol?.replace('^', '') }))
  const items = [...idxItems, ...Object.values(ticks)]
  const doubled = items.length ? [...items, ...items] : []
  const statusLabel = { connected: 'Live', connecting: 'Connecting', disconnected: 'Offline' }

  return (
    <header className="top-bar">
      <button className="menu-btn" onClick={onOpenMenu} aria-label="Open menu"><Menu size={18} /></button>
      <div className="ticker-wrap">
        {doubled.length > 0 ? (
          <div className="ticker-track">
            {doubled.map((t, i) => {
              const label = t._isIndex ? (TICKER_INDEX_NAMES[t.symbol] || t.name || t.symbol) : t.symbol
              const formattedPrice = t._isIndex
                ? Number(t.price || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                : `₹${t.price?.toFixed(2)}`
              return (
                <button
                  key={`${t.symbol}-${i}`}
                  className="ticker-item"
                  onClick={() => t._isIndex ? (onSelectIndex && onSelectIndex()) : (onSelectStock && onSelectStock(t.symbol))}
                  title={t._isIndex ? `${label} live index` : `Open ${t.symbol} details`}
                  tabIndex={i >= items.length ? -1 : 0}
                >
                  <span className="ticker-sym">{label}</span>
                  <span className="ticker-price">{formattedPrice}</span>
                  <span className={`ticker-chg ${t.change_pct >= 0 ? 'up' : 'dn'}`}>
                    {t.change_pct >= 0 ? '+' : '−'}{Math.abs(t.change_pct || 0).toFixed(2)}%
                  </span>
                </button>
              )
            })}
          </div>
        ) : (
          <div className="ticker-empty">Live prices appear here once the backend is running.</div>
        )}
      </div>
      <div className={`ws-status ${wsStatus}`} title={STATUS_TEXT[wsStatus]}>
        <div className="live-dot" />
        <span className="label">{statusLabel[wsStatus] || 'Offline'}</span>
      </div>
      <button onClick={onOpenAiConfig} className="ai-settings-btn" title="Choose the AI model used for analysis">
        <Bot size={16} />
        <span className="label">AI settings</span>
        <span className="pulse-dot" />
      </button>
    </header>
  )
}

// ─── App ──────────────────────────────────────────────────────────────────────
export default function App() {
  const { ticks, indices, lastTickAt, wsStatus } = useTickFeed()
  const navigate = useNavigate()
  const [selectedStock, setSelectedStock] = useState(null)
  const [showAiConfig, setShowAiConfig] = useState(false)
  const [riskScore, setRiskScore] = useState(() => {
    const s = localStorage.getItem('risk_score')
    return s ? parseInt(s) : null
  })
  const [portfolio, setPortfolio] = useState(() => {
    const p = localStorage.getItem('portfolio')
    return p ? JSON.parse(p) : []
  })
  const [quizAnswers, setQuizAnswers] = useState({})
  const [menuOpen, setMenuOpen] = useState(false)
  const { pathname } = useLocation()
  useEffect(() => { window.scrollTo(0, 0) }, [pathname])

  const saveRiskScore = (s) => {
    setRiskScore(s)
    localStorage.setItem('risk_score', s)
  }

  const savePortfolio = (p) => {
    setPortfolio(p)
    localStorage.setItem('portfolio', JSON.stringify(p))
  }

  const openStockModal = (sym) => {
    if (!sym) return
    const clean = sym.replace('.NS', '').replace('.BO', '').toUpperCase()
    setSelectedStock(clean)
  }

  return (
    <AppContext.Provider value={{
      ticks,
      indices,
      lastTickAt,
      riskScore,
      saveRiskScore,
      portfolio,
      savePortfolio,
      quizAnswers,
      setQuizAnswers,
      openStockModal,
    }}>
      <div className="app-layout">
        <Sidebar ticks={ticks} wsStatus={wsStatus} open={menuOpen} onClose={() => setMenuOpen(false)} />
        <div className="main-content">
          <TickerTape
            ticks={ticks}
            indices={indices}
            wsStatus={wsStatus}
            onSelectStock={openStockModal}
            onSelectIndex={() => navigate('/live')}
            onOpenAiConfig={() => setShowAiConfig(true)}
            onOpenMenu={() => setMenuOpen(true)}
          />
          <main className="page-container">
            <Routes>
              <Route path="/" element={<HomePage />} />
              <Route path="/watchlist" element={<WatchlistPage />} />
              <Route path="/quiz" element={<QuizPage />} />
              <Route path="/portfolio" element={<PortfolioPage />} />
              <Route path="/recommendations" element={<RecommendationsPage />} />
              <Route path="/live" element={<LiveFeedPage />} />
              <Route path="/orderblocks" element={<OrderBlockPage />} />
            </Routes>
          </main>
          <BottomNav />
        </div>
      </div>

      {selectedStock && (
        <TickertapeStockModal
          symbol={selectedStock}
          ticks={ticks}
          onClose={() => setSelectedStock(null)}
        />
      )}

      <AIConfigModal
        isOpen={showAiConfig}
        onClose={() => setShowAiConfig(false)}
      />
    </AppContext.Provider>
  )
}


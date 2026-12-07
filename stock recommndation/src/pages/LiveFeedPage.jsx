import React, { useState, useEffect, useRef } from 'react'
import { useApp } from '../App'
import {
  AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid,
  BarChart, Bar, Cell, ReferenceLine,
} from 'recharts'

import { API } from '../config'

function formatVol(v) {
  if (!v) return '—'
  if (v >= 1e7) return `${(v / 1e7).toFixed(2)} Cr`
  if (v >= 1e5) return `${(v / 1e5).toFixed(2)} L`
  return v.toLocaleString('en-IN')
}

function PriceCell({ value, prevValue, symbol }) {
  const moved = prevValue !== undefined && value !== undefined && value !== prevValue
  const up = value >= (prevValue ?? value)
  const flashClass = moved ? (up ? 'flash-green' : 'flash-red') : ''
  return (
    <span key={`${symbol}-${value}`} className={`mono ${flashClass}`} style={{ fontWeight: 700, padding: '2px 4px', borderRadius: 4 }}>
      ₹{value?.toFixed(2)}
    </span>
  )
}

function ChangeCell({ chg, pct }) {
  const up = pct >= 0
  return (
    <span className={`badge ${up ? 'badge-green' : 'badge-red'}`}>
      {up ? '▲' : '▼'} {Math.abs(pct).toFixed(2)}%
    </span>
  )
}

function MarketTable({ title, icon, data, loading, colorKey, onSelectStock, prevPrices }) {
  return (
    <div className="market-table-wrap">
      <div className="market-table-header">
        <div className="market-table-title">
          <span className="icon">{icon}</span>
          {title}
        </div>
        {loading && <div style={{ width: 14, height: 14, border: '2px solid var(--clr-border)', borderTopColor: 'var(--clr-primary)', borderRadius: '50%', animation: 'spin 0.8s linear infinite' }} />}
      </div>
      {loading && !data.length ? (
        <div style={{ padding: 16 }}>
          {[1, 2, 3, 4, 5].map(i => (
            <div key={i} className="skeleton" style={{ height: 36, marginBottom: 6 }} />
          ))}
        </div>
      ) : (
        <table className="data-table">
          <thead>
            <tr>
              <th>Symbol</th>
              <th>Price</th>
              <th>Change</th>
              {colorKey === 'volume' && <th>Volume</th>}
            </tr>
          </thead>
          <tbody>
            {data.map(s => (
              <tr key={s.symbol} style={{ cursor: 'pointer' }} onClick={() => onSelectStock && onSelectStock(s.symbol)}>
                <td><span className="mono" style={{ fontWeight: 700, fontSize: 12 }}>{s.symbol}</span></td>
                <td><PriceCell symbol={s.symbol} value={s.price} prevValue={prevPrices?.[s.symbol]} /></td>
                <td><ChangeCell chg={s.change} pct={s.change_pct} /></td>
                {colorKey === 'volume' && <td style={{ fontSize: 11, color: 'var(--clr-text-3)' }}>{formatVol(s.volume)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

function IndexBanner({ indices, prevIdxPrices }) {
  return (
    <div style={{ display: 'flex', gap: 16, marginBottom: 24, flexWrap: 'wrap' }}>
      {indices.map(idx => {
        const up = (idx.change_pct ?? 0) >= 0
        const sym = idx.symbol?.replace('^', '')
        const prevP = prevIdxPrices?.[sym]
        const moved = prevP !== undefined && idx.price !== undefined && prevP !== idx.price
        const flashCls = moved ? (idx.price > prevP ? 'flash-green' : 'flash-red') : ''
        return (
          <div key={sym} style={{
            background: up ? 'var(--clr-green-lt)' : 'var(--clr-red-lt)',
            border: `1px solid ${up ? 'var(--clr-green-lt)' : 'var(--clr-red-lt)'}`,
            borderRadius: 'var(--r-lg)',
            padding: '12px 20px',
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16,
            flex: 1, minWidth: 200,
          }}>
            <div>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--clr-text-3)', display: 'flex', alignItems: 'center', gap: 6 }}>
                <span>{sym === 'NSEI' ? 'NIFTY 50' : sym === 'BSESN' ? 'SENSEX' : sym === 'NSEBANK' ? 'BANK NIFTY' : idx.name || sym}</span>
                <span className="live-dot" style={{ width: 6, height: 6 }} />
              </div>
              <div key={`${sym}-${idx.price}`} className={flashCls} style={{ fontSize: 22, fontWeight: 800, fontFamily: 'var(--font-mono)', color: up ? 'var(--clr-green)' : 'var(--clr-red)', borderRadius: 4, display: 'inline-block' }}>
                {idx.price?.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </div>
              <div style={{ fontSize: 12, fontWeight: 600, color: up ? 'var(--clr-green)' : 'var(--clr-red)' }}>
                {up ? '▲' : '▼'} {idx.change !== undefined ? `${idx.change >= 0 ? '+' : ''}${Number(idx.change).toFixed(2)} (` : ''}{Math.abs(idx.change_pct || 0).toFixed(2)}%{idx.change !== undefined ? ')' : ''}
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}

function TickChart({ ticks }) {
  const items = Object.values(ticks)
  if (!items.length) return null
  const data = items.map(t => ({ name: t.symbol, pct: parseFloat((t.change_pct || 0).toFixed(2)) }))
    .sort((a, b) => b.pct - a.pct).slice(0, 12)

  return (
    <div className="card" style={{ marginBottom: 24 }}>
      <div className="card-header">
        <div className="card-title">📡 Live Market Overview</div>
        <span className="badge badge-green">
          <div className="live-dot" style={{ width: 6, height: 6 }} /> {items.length} Stocks Live
        </span>
      </div>
      <div className="chart-container">
        <ResponsiveContainer>
          <BarChart data={data} margin={{ top: 4, right: 8, bottom: 4, left: 8 }}>
            <CartesianGrid vertical={false} stroke="var(--clr-border)" />
            <ReferenceLine y={0} stroke="var(--clr-border-2)" />
            <XAxis dataKey="name" tick={{ fontSize: 10 }} axisLine={false} tickLine={false} interval={0} />
            <YAxis tick={{ fontSize: 11 }} tickFormatter={v => `${v}%`} axisLine={false} tickLine={false} width={40} />
            <Tooltip cursor={{ fill: 'var(--clr-surface-2)' }} formatter={(v) => [`${v}%`, 'Change today']} contentStyle={{ fontSize: 13 }} />
            <Bar dataKey="pct" fill="var(--clr-primary)"
              radius={[4, 4, 0, 0]}
              label={false}
            >
              {data.map((d, i) => (
                <Cell key={i} fill={d.pct >= 0 ? 'var(--clr-green)' : 'var(--clr-red)'} radius={d.pct >= 0 ? [4, 4, 0, 0] : [0, 0, 4, 4]} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  )
}

function TickerBoard({ ticks, prevPrices, lastTickAt, onSelectStock }) {
  const items = Object.values(ticks)
  if (!items.length) return null
  const timeStr = lastTickAt ? new Date(lastTickAt).toLocaleTimeString('en-IN') : null

  return (
    <div className="card" style={{ marginBottom: 20 }}>
      <div className="card-header">
        <div className="card-title">⚡ Tick-by-Tick Feed</div>
        <span className="badge badge-green" style={{ fontSize: 10 }}>
          <div className="live-dot" style={{ width: 6, height: 6 }} /> LIVE{timeStr ? ` · ${timeStr} (4s)` : ''}
        </span>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: 8 }}>
        {items.map(t => {
          const up = t.change_pct >= 0
          const prevP = prevPrices?.[t.symbol]
          const moved = prevP !== undefined && t.price !== undefined && prevP !== t.price
          const flashCls = moved ? (t.price > prevP ? 'flash-green' : 'flash-red') : ''
          return (
            <div
              key={t.symbol}
              onClick={() => onSelectStock && onSelectStock(t.symbol)}
              style={{
                background: up ? 'var(--clr-green-lt)' : 'var(--clr-red-lt)',
                border: `1px solid ${up ? 'var(--clr-green-lt)' : 'var(--clr-red-lt)'}`,
                borderRadius: 'var(--r-md)',
                padding: '8px 12px',
                display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                cursor: 'pointer',
              }}
            >
              <div>
                <div style={{ fontSize: 11, fontWeight: 800, fontFamily: 'var(--font-mono)' }}>{t.symbol}</div>
                <div key={`${t.symbol}-${t.price}`} className={flashCls} style={{ fontSize: 13, fontWeight: 700, fontFamily: 'var(--font-mono)', borderRadius: 3 }}>
                  ₹{t.price?.toFixed(2)}
                </div>
              </div>
              <span className={`badge ${up ? 'badge-green' : 'badge-red'}`} style={{ fontSize: 10 }}>
                {up ? '+' : ''}{t.change_pct?.toFixed(2)}%
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export default function LiveFeedPage() {
  const { ticks, indices: ctxIndices, lastTickAt, openStockModal } = useApp()
  const [gainers, setGainers] = useState([])
  const [losers, setLosers] = useState([])
  const [volume, setVolume] = useState([])
  const [snapshotIndices, setSnapshotIndices] = useState([])
  const [loading, setLoading] = useState(true)
  const [lastUpdate, setLastUpdate] = useState(null)
  const prevIdxPricesRef = useRef({})
  const prevTickPricesRef = useRef({})
  const prevTablePricesRef = useRef({})
  const listsRef = useRef({ gainers: [], losers: [], volume: [] })

  useEffect(() => {
    listsRef.current = { gainers, losers, volume }
  }, [gainers, losers, volume])

  const fetchAll = async (silent = false) => {
    if (!silent) setLoading(true)
    try {
      const [g, l, v, idxRes] = await Promise.all([
        fetch(`${API}/api/market/gainers`).then(r => r.json()),
        fetch(`${API}/api/market/losers`).then(r => r.json()),
        fetch(`${API}/api/market/volume`).then(r => r.json()),
        fetch(`${API}/api/market/indices`).then(r => r.json()),
      ])
      if (Array.isArray(g)) setGainers(g)
      if (Array.isArray(l)) setLosers(l)
      if (Array.isArray(v)) setVolume(v)
      if (Array.isArray(idxRes?.indices) && idxRes.indices.length) {
        setSnapshotIndices(idxRes.indices)
      }
      setLastUpdate(new Date().toLocaleTimeString('en-IN'))
    } catch (e) {
      console.error('Feed error:', e)
    }
    if (!silent) setLoading(false)
  }

  useEffect(() => {
    let active = true
    fetchAll(false)

    // Fast 4s real-time index refresh
    const idxTimer = setInterval(async () => {
      try {
        const res = await fetch(`${API}/api/market/indices`)
        if (!res.ok) return
        const d = await res.json()
        if (active && Array.isArray(d?.indices) && d.indices.length) {
          setSnapshotIndices(d.indices)
          setLastUpdate(new Date().toLocaleTimeString('en-IN'))
        }
      } catch (_) {}
    }, 4000)

    // Fast 5s real-time price refresh for all visible Gainers, Losers & Volume Shakers rows
    const tableQuoteTimer = setInterval(async () => {
      const syms = [
        ...listsRef.current.gainers.map(s => s.symbol),
        ...listsRef.current.losers.map(s => s.symbol),
        ...listsRef.current.volume.map(s => s.symbol),
      ].filter(Boolean)
      const uniq = [...new Set(syms)].slice(0, 35)
      if (!uniq.length) return
      try {
        const res = await fetch(`${API}/api/market/quotes?symbols=${encodeURIComponent(uniq.join(','))}&fresh=true`)
        if (!res.ok) return
        const d = await res.json()
        if (!active || !Array.isArray(d?.quotes) || !d.quotes.length) return
        const qMap = {}
        d.quotes.forEach(q => { if (q?.symbol) qMap[q.symbol] = q })
        const pMap = { ...prevTablePricesRef.current }
        ;[...listsRef.current.gainers, ...listsRef.current.losers, ...listsRef.current.volume].forEach(r => {
          if (r?.symbol && r?.price) pMap[r.symbol] = r.price
        })
        prevTablePricesRef.current = pMap

        const mergeList = (list) => list.map(row => {
          const q = qMap[row.symbol]
          return q && q.price > 0
            ? { ...row, price: q.price, change: q.change, change_pct: q.change_pct, volume: q.volume || row.volume }
            : row
        })
        setGainers(mergeList)
        setLosers(mergeList)
        setVolume(mergeList)
        setLastUpdate(new Date().toLocaleTimeString('en-IN'))
      } catch (_) {}
    }, 5000)

    // Refresh full NIFTY 500 rankings quietly every 20s
    const rankTimer = setInterval(() => fetchAll(true), 20000)

    return () => {
      active = false
      clearInterval(idxTimer)
      clearInterval(tableQuoteTimer)
      clearInterval(rankTimer)
    }
  }, [])

  const indices = (ctxIndices && ctxIndices.length) ? ctxIndices : snapshotIndices

  useEffect(() => {
    const t = setTimeout(() => {
      indices.forEach(idx => {
        if (idx?.price) prevIdxPricesRef.current[idx.symbol?.replace('^', '')] = idx.price
      })
    }, 600)
    return () => clearTimeout(t)
  }, [indices])

  useEffect(() => {
    const t = setTimeout(() => {
      Object.values(ticks).forEach(tk => {
        if (tk?.symbol && tk?.price) prevTickPricesRef.current[tk.symbol] = tk.price
      })
    }, 600)
    return () => clearTimeout(t)
  }, [ticks])

  return (
    <div>
      <div className="page-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1>Live market</h1>
          <p>Real-time NSE tick data · Indices (4s), Movers & Tick Feed (4–5s)</p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span className="badge badge-green" style={{ fontSize: 11 }}>
            <div className="live-dot" style={{ width: 6, height: 6 }} />
            LIVE{lastUpdate ? ` · ${lastUpdate}` : ''}
          </span>
          <button className="btn btn-secondary btn-sm" onClick={() => fetchAll(false)} disabled={loading}>
            {loading ? '⏳' : '🔄'} Refresh
          </button>
        </div>
      </div>

      {/* Index banner */}
      {indices.length > 0 && <IndexBanner indices={indices} prevIdxPrices={prevIdxPricesRef.current} />}

      {/* Live tick board */}
      <TickerBoard ticks={ticks} prevPrices={prevTickPricesRef.current} lastTickAt={lastTickAt} onSelectStock={openStockModal} />

      {/* Bar chart overview */}
      <TickChart ticks={ticks} />

      {/* Three tables */}
      <div className="market-grid">
        <MarketTable title="Top Gainers" icon="🚀" data={gainers} loading={loading} colorKey="gain" onSelectStock={openStockModal} prevPrices={prevTablePricesRef.current} />
        <MarketTable title="Top Losers" icon="📉" data={losers} loading={loading} colorKey="loss" onSelectStock={openStockModal} prevPrices={prevTablePricesRef.current} />
        <MarketTable title="Volume Shakers" icon="🔥" data={volume} loading={loading} colorKey="volume" onSelectStock={openStockModal} prevPrices={prevTablePricesRef.current} />
      </div>
    </div>
  )
}

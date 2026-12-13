import React, { useState } from 'react'
import { Eye, EyeOff, Lock, Mail, User, ArrowRight, Activity, Layers, Briefcase, History } from 'lucide-react'
import { API } from '../config'

const HIGHLIGHTS = [
  { icon: Activity, title: 'Live NSE & BSE Feed', desc: 'Real-time NIFTY 50, BANK NIFTY, SENSEX & stocks' },
  { icon: Layers, title: 'Order Blocks & Flow', desc: 'Intraday OB zones, 5-signal confluence & volume ladder' },
  { icon: Briefcase, title: 'Paper Trading Desk', desc: 'Live MTM, Risk Guardian sizing & 15:15 flat rule' },
  { icon: History, title: 'Time Machine Backtesting', desc: '10,000 Monte Carlo replays & 60-day ORB replay' },
]

function hasNumberSeries(p = '') {
  for (let i = 0; i <= p.length - 3; i++) {
    const a = p[i], b = p[i + 1], c = p[i + 2]
    if (/[0-9]/.test(a) && /[0-9]/.test(b) && /[0-9]/.test(c)) {
      const da = Number(a), db = Number(b), dc = Number(c)
      if ((db - da === 1 && dc - db === 1) || (db - da === -1 && dc - db === -1) || (da === db && db === dc)) {
        return true
      }
    }
  }
  return false
}

function checkPasswordRules(password = '', email = '') {
  const lowPass = password.toLowerCase()
  const cleanEmail = (email || '').trim().toLowerCase()
  const localPart = cleanEmail.split('@')[0] || ''
  const containsEmail = Boolean(
    cleanEmail && (lowPass.includes(cleanEmail) || (localPart.length >= 3 && lowPass.includes(localPart)))
  )
  return [
    { key: 'len', label: 'Length > 6 characters (min 7)', ok: password.length > 6 },
    { key: 'upper', label: 'At least 1 uppercase letter (A-Z)', ok: /[A-Z]/.test(password) },
    { key: 'special', label: 'At least 1 unique/special char (!@#...)', ok: /[^A-Za-z0-9]/.test(password) },
    { key: 'noemail', label: 'Does not contain your email ID', ok: password.length > 0 && !containsEmail },
    { key: 'noseries', label: 'No number series (e.g. 123, 987, 111)', ok: password.length > 0 && !hasNumberSeries(password) },
  ]
}

export default function LoginPage({ onLogin }) {
  const [mode, setMode] = useState('login') // 'login' | 'register'
  const [name, setName] = useState('')
  const [email, setEmail] = useState('trader@indiastocks.ai')
  const [password, setPassword] = useState('India@2026')
  const [showPass, setShowPass] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [successMsg, setSuccessMsg] = useState('')

  const passwordRules = checkPasswordRules(password, email)

  const submitAuth = async (e) => {
    e.preventDefault()
    setError('')
    setSuccessMsg('')
    if (mode === 'register') {
      const failed = passwordRules.find(r => !r.ok)
      if (failed) {
        setError(`Password rule failed: ${failed.label}`)
        return
      }
    }
    setLoading(true)
    try {
      const endpoint = mode === 'register' ? '/api/auth/register' : '/api/auth/login'
      const body = mode === 'register' ? { name, email, password } : { email, password }
      const res = await fetch(`${API}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const d = await res.json()
      if (!res.ok) throw new Error(d?.detail || 'Authentication failed')
      if (mode === 'register') {
        setMode('login')
        setName('')
        setPassword('')
        setSuccessMsg('Account created successfully! Please sign in to open your Dashboard.')
      } else {
        onLogin(d.user, d.token)
      }
    } catch (err) {
      setError(err.message)
    }
    setLoading(false)
  }

  const handleDemoLogin = async () => {
    setError('')
    setLoading(true)
    try {
      const res = await fetch(`${API}/api/auth/demo`, { method: 'POST' })
      const d = await res.json()
      if (!res.ok) throw new Error(d?.detail || 'Demo login failed')
      onLogin(d.user, d.token)
    } catch (err) {
      setError(err.message)
    }
    setLoading(false)
  }

  return (
    <div style={{
      minHeight: '100vh',
      background: 'var(--clr-bg)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '24px 16px',
    }}>
      <div style={{
        width: '100%',
        maxWidth: 960,
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(310px, 1fr))',
        gap: 24,
        alignItems: 'stretch',
      }}>
        {/* Left Brand & Platform Overview */}
        <div style={{
          background: '#0F1B33',
          color: '#F8FAFC',
          borderRadius: 18,
          padding: '32px 28px',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          border: '1px solid rgba(255,255,255,0.08)',
        }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 24 }}>
              <div style={{
                width: 44,
                height: 44,
                borderRadius: 12,
                background: '#F59E0B',
                color: '#0F1B33',
                display: 'grid',
                placeItems: 'center',
                fontSize: 22,
                fontWeight: 800,
              }}>
                ₹
              </div>
              <div>
                <div style={{ fontSize: 20, fontWeight: 800, letterSpacing: '-0.02em' }}>IndiaStocks AI</div>
                <div style={{ fontSize: 12.5, color: '#94A3B8' }}>Your Indian market co-pilot</div>
              </div>
            </div>

            <h1 style={{ fontSize: 26, fontWeight: 800, lineHeight: 1.25, margin: '0 0 12px', color: '#FFFFFF' }}>
              Smarter NSE &amp; BSE analysis, live flow &amp; backtesting.
            </h1>
            <p style={{ fontSize: 13.5, color: '#CBD5E1', lineHeight: 1.6, margin: '0 0 24px' }}>
              Sign in to access your live market dashboard, Order Block terminal, AI recommendations, paper trading desk, and portfolio analytics.
            </p>

            <div style={{ display: 'grid', gap: 14 }}>
              {HIGHLIGHTS.map((h, i) => {
                const Icon = h.icon
                return (
                  <div key={i} style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
                    <div style={{
                      width: 32,
                      height: 32,
                      borderRadius: 8,
                      background: 'rgba(245, 158, 11, 0.14)',
                      color: '#FBBF24',
                      display: 'grid',
                      placeItems: 'center',
                      flexShrink: 0,
                    }}>
                      <Icon size={16} />
                    </div>
                    <div>
                      <div style={{ fontSize: 13.5, fontWeight: 700, color: '#F8FAFC' }}>{h.title}</div>
                      <div style={{ fontSize: 12, color: '#94A3B8' }}>{h.desc}</div>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>

          <div style={{
            marginTop: 28,
            paddingTop: 16,
            borderTop: '1px solid rgba(255,255,255,0.1)',
            fontSize: 11.5,
            color: '#94A3B8',
            display: 'flex',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
          }}>
            <span>NSE &amp; BSE Real-Time</span>
            <span>Research &amp; Paper Execution</span>
          </div>
        </div>

        {/* Right Sign In / Sign Up Card */}
        <div className="card" style={{ padding: '32px 28px', display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
          <div style={{ marginBottom: 20 }}>
            <div className="tabs" style={{ marginBottom: 16 }}>
              <button
                type="button"
                className={`tab-btn ${mode === 'login' ? 'active' : ''}`}
                onClick={() => { setMode('login'); setError('') }}
              >
                Sign In
              </button>
              <button
                type="button"
                className={`tab-btn ${mode === 'register' ? 'active' : ''}`}
                onClick={() => { setMode('register'); setError(''); setSuccessMsg(''); setEmail(''); setPassword('') }}
              >
                Create Account
              </button>
            </div>
            <h2 style={{ margin: '0 0 4px', fontSize: 22, fontWeight: 800 }}>
              {mode === 'login' ? 'Welcome back, Trader' : 'Create your account'}
            </h2>
            <p style={{ margin: 0, fontSize: 13, color: 'var(--clr-text-3)' }}>
              {mode === 'login'
                ? 'Sign in to continue to your live market dashboard.'
                : 'Set up your personal IndiaStocks AI workspace in seconds.'}
            </p>
          </div>

          <form onSubmit={submitAuth} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {mode === 'register' && (
              <div>
                <label style={{ fontSize: 12, fontWeight: 600, color: 'var(--clr-text-2)', display: 'block', marginBottom: 5 }}>
                  Full Name
                </label>
                <div style={{ position: 'relative' }}>
                  <User size={15} style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)', color: 'var(--clr-text-3)' }} />
                  <input
                    type="text"
                    required
                    placeholder="e.g. Rohit Prasad"
                    value={name}
                    onChange={e => setName(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '10px 12px 10px 34px',
                      borderRadius: 10,
                      border: '1px solid var(--clr-border)',
                      background: 'var(--clr-surface-2)',
                      color: 'var(--clr-text-1)',
                      fontSize: 14,
                    }}
                  />
                </div>
              </div>
            )}

            <div>
              <label style={{ fontSize: 12, fontWeight: 600, color: 'var(--clr-text-2)', display: 'block', marginBottom: 5 }}>
                Email Address
              </label>
              <div style={{ position: 'relative' }}>
                <Mail size={15} style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)', color: 'var(--clr-text-3)' }} />
                <input
                  type="email"
                  required
                  placeholder="you@example.com"
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '10px 12px 10px 34px',
                    borderRadius: 10,
                    border: '1px solid var(--clr-border)',
                    background: 'var(--clr-surface-2)',
                    color: 'var(--clr-text-1)',
                    fontSize: 14,
                  }}
                />
              </div>
            </div>

            <div>
              <label style={{ fontSize: 12, fontWeight: 600, color: 'var(--clr-text-2)', display: 'block', marginBottom: 5 }}>
                Password
              </label>
              <div style={{ position: 'relative' }}>
                <Lock size={15} style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)', color: 'var(--clr-text-3)' }} />
                <input
                  type={showPass ? 'text' : 'password'}
                  required
                  placeholder="Enter password"
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '10px 38px 10px 34px',
                    borderRadius: 10,
                    border: '1px solid var(--clr-border)',
                    background: 'var(--clr-surface-2)',
                    color: 'var(--clr-text-1)',
                    fontSize: 14,
                  }}
                />
                <button
                  type="button"
                  onClick={() => setShowPass(s => !s)}
                  aria-label={showPass ? 'Hide password' : 'Show password'}
                  style={{
                    position: 'absolute',
                    right: 10,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    background: 'none',
                    border: 'none',
                    color: 'var(--clr-text-3)',
                    cursor: 'pointer',
                    padding: 2,
                  }}
                >
                  {showPass ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
              {mode === 'register' && (
                <div style={{
                  marginTop: 8,
                  padding: '8px 10px',
                  borderRadius: 8,
                  background: 'var(--clr-surface-2)',
                  border: '1px solid var(--clr-border)',
                  display: 'grid',
                  gap: 3,
                  fontSize: 11.5,
                }}>
                  {passwordRules.map(r => (
                    <div key={r.key} style={{ color: !password ? 'var(--clr-text-3)' : (r.ok ? 'var(--clr-green)' : 'var(--clr-red)'), fontWeight: r.ok ? 600 : 500 }}>
                      {!password ? '•' : (r.ok ? '✓' : '✗')} {r.label}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {successMsg && (
              <div style={{
                padding: '9px 12px',
                borderRadius: 8,
                background: 'rgba(22, 163, 74, 0.12)',
                color: 'var(--clr-green)',
                fontSize: 12.5,
                fontWeight: 600,
              }}>
                {successMsg}
              </div>
            )}

            {error && (
              <div style={{
                padding: '9px 12px',
                borderRadius: 8,
                background: 'rgba(220, 38, 38, 0.1)',
                color: 'var(--clr-red)',
                fontSize: 12.5,
                fontWeight: 600,
              }}>
                {error}
              </div>
            )}

            <button className="btn btn-primary" type="submit" disabled={loading} style={{ width: '100%', justifyContent: 'center', padding: '11px 16px', fontSize: 14.5 }}>
              {loading ? (mode === 'login' ? 'Signing in…' : 'Creating account…') : (mode === 'login' ? 'Sign In to Dashboard' : 'Create Account')}
              <ArrowRight size={16} />
            </button>
          </form>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '18px 0' }}>
            <div style={{ flex: 1, height: 1, background: 'var(--clr-border)' }} />
            <span style={{ fontSize: 11.5, color: 'var(--clr-text-3)' }}>OR</span>
            <div style={{ flex: 1, height: 1, background: 'var(--clr-border)' }} />
          </div>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleDemoLogin}
            disabled={loading}
            style={{ width: '100%', justifyContent: 'center' }}
          >
            Continue as Demo Trader (1-Click)
          </button>

          <div style={{ fontSize: 11.5, color: 'var(--clr-text-3)', textAlign: 'center', marginTop: 12 }}>
            Demo credentials: <code>trader@indiastocks.ai</code> / <code>India@2026</code>
          </div>
        </div>
      </div>
    </div>
  )
}

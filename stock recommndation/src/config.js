/**
 * Centralized API & WebSocket Configuration
 * Supports Local Development, Vercel Full-Stack (Vite + Python Serverless /api), and Render/External Backends
 */
const rawApiUrl = import.meta.env.VITE_API_URL
const isLocalhost =
  typeof window !== 'undefined' &&
  (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')

export const API =
  rawApiUrl !== undefined && rawApiUrl !== ''
    ? rawApiUrl.replace(/\/+$/, '')
    : (isLocalhost ? 'http://localhost:8000' : '')

export function getWsUrl() {
  if (import.meta.env.VITE_WS_URL) {
    return import.meta.env.VITE_WS_URL
  }
  if (API && /^https?:\/\//i.test(API)) {
    return API.replace(/^http/i, 'ws') + '/ws/feed'
  }
  if (typeof window === 'undefined' || isLocalhost) {
    return 'ws://localhost:8000/ws/feed'
  }
  // Same-origin Vercel serverless deployment: use HTTP live-tick polling instead of WebSockets
  return null
}

export default API

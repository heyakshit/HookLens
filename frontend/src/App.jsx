
import { useCallback, useEffect, useRef, useState } from 'react'
import { apiRequest } from './api.js'
import './App.css'

const SENSITIVE_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'api-key',
  'x-auth-token',
  'x-access-token',
])

function formatTimestamp(value) {
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(date)
}

function getPayloadPreview(body) {
  const preview = JSON.stringify(body)
  return preview.length > 120 ? `${preview.slice(0, 120)}…` : preview
}

function EventDashboard({ onLogout, sessionWarning }) {
  const [events, setEvents] = useState([])
  const [selectedId, setSelectedId] = useState(null)
  const [selectedEvent, setSelectedEvent] = useState(null)
  const [isLoading, setIsLoading] = useState(true)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [isDetailLoading, setIsDetailLoading] = useState(false)
  const [apiError, setApiError] = useState('')
  const [detailError, setDetailError] = useState('')
  const [isConnected, setIsConnected] = useState(null)
  const eventRequestRef = useRef(null)

  const loadEvents = useCallback(async () => {
    const controller = new AbortController()
    eventRequestRef.current?.abort()
    eventRequestRef.current = controller

    try {
      const data = await apiRequest('/api/events', { signal: controller.signal })

      if (!Array.isArray(data.events)) {
        throw new Error('The server returned an unexpected events response.')
      }

      if (!controller.signal.aborted) {
        setEvents(data.events)
        setApiError('')
        setIsConnected(true)
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setApiError(error.message || 'Could not load webhook events. Check that the backend is running.')
        setIsConnected(false)
      }
    } finally {
      if (!controller.signal.aborted) {
        setIsLoading(false)
        setIsRefreshing(false)
      }
    }
  }, [])

  useEffect(() => {
    const initialLoadId = window.setTimeout(loadEvents, 0)
    const intervalId = window.setInterval(loadEvents, 3000)
    return () => {
      window.clearTimeout(initialLoadId)
      window.clearInterval(intervalId)
      eventRequestRef.current?.abort()
    }
  }, [loadEvents])

  useEffect(() => {
    if (!selectedId) {
      return undefined
    }

    let isCurrent = true
    const controller = new AbortController()

    async function loadEventDetails() {
      try {
        const data = await apiRequest(`/api/events/${encodeURIComponent(selectedId)}`, {
          signal: controller.signal,
        })

        if (isCurrent) {
          setSelectedEvent(data.event)
        }
      } catch (error) {
        if (isCurrent && !controller.signal.aborted) {
          setDetailError(error.message || 'Could not load this event.')
        }
      } finally {
        if (isCurrent) {
          setIsDetailLoading(false)
        }
      }
    }

    loadEventDetails()
    return () => {
      isCurrent = false
      controller.abort()
    }
  }, [selectedId])

  function handleSelectEvent(eventId) {
    setSelectedEvent(null)
    setDetailError('')
    setIsDetailLoading(true)
    setSelectedId(eventId)
  }

  async function handleRefresh() {
    setIsRefreshing(true)
    await loadEvents()
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="HookLens home">
          <span className="brand-mark" aria-hidden="true">H</span>
          <span>HookLens</span>
        </a>
        <div className={`connection ${isConnected === false ? 'connection-offline' : ''}`} role="status">
          <span className="connection-dot" />
          {isConnected === null ? 'Connecting' : isConnected ? 'API connected' : 'API unavailable'}
        </div>
        <button className="logout-button" type="button" onClick={onLogout}>Sign out</button>
      </header>

      <main className="dashboard">
        {sessionWarning && <div className="error-banner" role="status">{sessionWarning}</div>}
        <section className="dashboard-heading">
          <div>
            <p className="eyebrow">INBOX / DEMO</p>
            <h1>Webhook events</h1>
            <p className="subtitle">Capture incoming requests and inspect every detail.</p>
          </div>
          <button className="refresh-button" type="button" onClick={handleRefresh} disabled={isRefreshing}>
            <span aria-hidden="true">↻</span>
            {isRefreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        </section>

        {apiError && (
          <div className="error-banner" role="alert">
            <strong>Could not load events.</strong> {apiError}
          </div>
        )}

        <div className="event-count-row">
          <h2>Recent requests</h2>
          <span>{events.length} {events.length === 1 ? 'event' : 'events'}</span>
        </div>

        {isLoading && !apiError ? (
          <div className="state-card" role="status">Loading webhook events…</div>
        ) : events.length === 0 && !apiError ? (
          <div className="state-card empty-state">
            <span className="empty-icon" aria-hidden="true">⇢</span>
            <h3>Waiting for your first webhook</h3>
            <p>Send a JSON POST request to the demo inbox endpoint to see it here.</p>
            <code>POST /api/inboxes/demo/webhooks</code>
          </div>
        ) : events.length > 0 ? (
          <div className="events-layout">
            <section className="event-list" aria-label="Captured webhook events">
              {events.map((event) => (
                <button
                  className={`event-row ${selectedId === event.id ? 'event-row-selected' : ''}`}
                  key={event.id}
                  type="button"
                  onClick={() => handleSelectEvent(event.id)}
                  aria-pressed={selectedId === event.id}
                >
                  <div className="event-row-top">
                    <span className={`method-badge method-${event.method.toLowerCase()}`}>{event.method}</span>
                    <time dateTime={event.receivedAt}>{formatTimestamp(event.receivedAt)}</time>
                  </div>
                  <code className="event-path">{event.path}</code>
                  <span className="payload-preview">{getPayloadPreview(event.body)}</span>
                </button>
              ))}
            </section>

            <section className="detail-panel" aria-label="Selected event details">
              {!selectedId ? (
                <div className="detail-placeholder">Select an event to inspect its request.</div>
              ) : isDetailLoading ? (
                <div className="detail-placeholder" role="status">Loading event details…</div>
              ) : detailError ? (
                <div className="detail-placeholder detail-error" role="alert">{detailError}</div>
              ) : selectedEvent ? (
                <>
                  <div className="detail-heading">
                    <div>
                      <p className="eyebrow">REQUEST DETAILS</p>
                      <h2>Captured event</h2>
                    </div>
                    <span className={`method-badge method-${selectedEvent.method.toLowerCase()}`}>
                      {selectedEvent.method}
                    </span>
                  </div>
                  <dl className="metadata-grid">
                    <div>
                      <dt>Event ID</dt>
                      <dd className="breakable">{selectedEvent.id}</dd>
                    </div>
                    <div>
                      <dt>Inbox</dt>
                      <dd>{selectedEvent.inboxId}</dd>
                    </div>
                    <div>
                      <dt>Request path</dt>
                      <dd><code>{selectedEvent.path}</code></dd>
                    </div>
                    <div>
                      <dt>Received</dt>
                      <dd>{formatTimestamp(selectedEvent.receivedAt)}</dd>
                    </div>
                    <div>
                      <dt>Content type</dt>
                      <dd>{selectedEvent.contentType || 'Not provided'}</dd>
                    </div>
                  </dl>
                  <div className="detail-section">
                    <h3>Headers</h3>
                    <pre className="json-block">{JSON.stringify(
                      Object.fromEntries(Object.entries(selectedEvent.headers || {}).map(([name, value]) => [
                        name,
                        SENSITIVE_HEADERS.has(name.toLowerCase()) ? '[REDACTED]' : value,
                      ])),
                      null,
                      2,
                    )}</pre>
                  </div>
                  <div className="detail-section">
                    <h3>Request body</h3>
                    <pre className="json-block">{JSON.stringify(selectedEvent.body, null, 2)}</pre>
                  </div>
                </>
              ) : null}
            </section>
          </div>
        ) : null}
        <footer className="dashboard-footer">Events refresh automatically every 3 seconds · newest first</footer>
      </main>
    </div>
  )
}

function isValidSession(data) {
  if (data?.authenticated !== true || typeof data.expiresAt !== 'string') {
    return false
  }

  const expiryTime = Date.parse(data.expiresAt)
  return Number.isFinite(expiryTime) && expiryTime > Date.now()
}

function AuthFrame({ children }) {
  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="HookLens home">
          <span className="brand-mark" aria-hidden="true">H</span>
          <span>HookLens</span>
        </a>
      </header>
      <main className="auth-page">{children}</main>
    </div>
  )
}

function App() {
  const [authStatus, setAuthStatus] = useState('checking')
  const [expiresAt, setExpiresAt] = useState(null)
  const [password, setPassword] = useState('')
  const [authError, setAuthError] = useState('')
  const [authNotice, setAuthNotice] = useState('')
  const [sessionWarning, setSessionWarning] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [sessionCheckAttempt, setSessionCheckAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    let isCurrent = true

    async function checkSession() {
      setAuthStatus('checking')
      setAuthError('')
      try {
        const data = await apiRequest('/api/dashboard/session', { signal: controller.signal })
        if (!isCurrent) return

        if (!isValidSession(data)) {
          setAuthStatus('anonymous')
          setAuthError('The backend returned an invalid session response. Please try again.')
          return
        }

        setExpiresAt(data.expiresAt)
        setAuthStatus('authenticated')
        setAuthNotice('')
      } catch (error) {
        if (!isCurrent) return
        setExpiresAt(null)
        setAuthStatus('anonymous')
        if (error.status !== 401) {
          setAuthError(error.message || 'Could not verify the dashboard session.')
        }
      }
    }

    checkSession()
    return () => {
      isCurrent = false
      controller.abort()
    }
  }, [sessionCheckAttempt])

  useEffect(() => {
    if (authStatus !== 'authenticated' || !expiresAt) return undefined

    let isCurrent = true
    const expireSession = () => {
      if (!isCurrent) return
      setExpiresAt(null)
      setAuthStatus('anonymous')
      setSessionWarning('')
      setAuthError('Your dashboard session expired. Sign in again to continue.')
    }

    async function verifySession() {
      try {
        const data = await apiRequest('/api/dashboard/session')
        if (!isCurrent) return
        if (!isValidSession(data)) {
          expireSession()
          return
        }
        setExpiresAt(data.expiresAt)
        setSessionWarning('')
      } catch (error) {
        if (!isCurrent) return
        if (error.status === 401) {
          expireSession()
        } else {
          setSessionWarning('Could not verify the session right now. The dashboard will lock when the session expires.')
        }
      }
    }

    const intervalId = window.setInterval(verifySession, 60_000)
    const expiryDelay = Math.max(0, Date.parse(expiresAt) - Date.now())
    const expiryId = window.setTimeout(expireSession, expiryDelay)

    return () => {
      isCurrent = false
      window.clearInterval(intervalId)
      window.clearTimeout(expiryId)
    }
  }, [authStatus, expiresAt])

  async function handleLogin(event) {
    event.preventDefault()
    if (isSubmitting) return

    setIsSubmitting(true)
    setAuthError('')
    setAuthNotice('')

    try {
      const data = await apiRequest('/api/dashboard/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      })

      if (!isValidSession(data)) {
        throw new Error('The backend returned an invalid login response. Please try again.')
      }

      setPassword('')
      setExpiresAt(data.expiresAt)
      setSessionWarning('')
      setAuthStatus('authenticated')
    } catch (error) {
      if (error.status === 401) {
        setAuthError('The password was not accepted. Please try again.')
      } else if (error.status === 503) {
        setAuthError('Dashboard sign-in is not configured on the backend.')
      } else {
        setAuthError(error.message || 'Could not sign in. Check the backend connection and try again.')
      }
    } finally {
      setIsSubmitting(false)
    }
  }

  async function handleLogout() {
    setAuthStatus('loggingOut')
    setExpiresAt(null)
    setPassword('')
    setAuthError('')
    setAuthNotice('')

    try {
      await apiRequest('/api/dashboard/logout', { method: 'POST' })
      setAuthNotice('You have signed out.')
    } catch {
      setAuthError('The dashboard was locked in this tab, but the backend could not confirm logout. The server session may remain valid until it expires.')
    } finally {
      setAuthStatus('anonymous')
    }
  }

  if (authStatus === 'checking' || authStatus === 'loggingOut') {
    return (
      <AuthFrame>
        <section className="auth-card" aria-live="polite" role="status">
          <p className="eyebrow">HOOKLENS DASHBOARD</p>
          <h1>{authStatus === 'checking' ? 'Checking your session' : 'Signing out'}</h1>
          <p className="subtitle">{authStatus === 'checking' ? 'Verifying your dashboard session…' : 'Closing the dashboard session…'}</p>
        </section>
      </AuthFrame>
    )
  }

  if (authStatus !== 'authenticated') {
    return (
      <AuthFrame>
        <section className="auth-card" aria-labelledby="login-title">
          <p className="eyebrow">HOOKLENS DASHBOARD</p>
          <h1 id="login-title">Sign in</h1>
          <p className="subtitle">Enter your dashboard password to inspect webhook events.</p>
          {authError && <div className="error-banner auth-message" role="alert">{authError}</div>}
          {authNotice && <div className="auth-notice" role="status">{authNotice}</div>}
          <form className="auth-form" onSubmit={handleLogin}>
            <label htmlFor="dashboard-password">Dashboard password</label>
            <input
              id="dashboard-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
              disabled={isSubmitting}
            />
            <button className="refresh-button auth-submit" type="submit" disabled={isSubmitting || password.length === 0}>
              {isSubmitting ? 'Signing in…' : 'Sign in'}
            </button>
          </form>
          <button
            className="auth-retry"
            type="button"
            onClick={() => setSessionCheckAttempt((attempt) => attempt + 1)}
            disabled={isSubmitting}
          >
            Check session again
          </button>
        </section>
      </AuthFrame>
    )
  }

  return (
    <EventDashboard
      onLogout={handleLogout}
      sessionWarning={sessionWarning}
    />
  )
}

export default App

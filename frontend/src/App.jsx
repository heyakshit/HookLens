
import { useCallback, useEffect, useState } from 'react'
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

async function readResponse(response) {
  let data

  try {
    data = await response.json()
  } catch {
    const message = response.ok
      ? `The server returned an unreadable response (HTTP ${response.status}).`
      : `Backend request failed with HTTP ${response.status}. Check that the backend is running.`
    throw new Error(message)
  }

  if (!response.ok) {
    throw new Error(data.message || 'The request could not be completed.')
  }

  return data
}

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

function App() {
  const [events, setEvents] = useState([])
  const [selectedId, setSelectedId] = useState(null)
  const [selectedEvent, setSelectedEvent] = useState(null)
  const [isLoading, setIsLoading] = useState(true)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [isDetailLoading, setIsDetailLoading] = useState(false)
  const [apiError, setApiError] = useState('')
  const [detailError, setDetailError] = useState('')
  const [isConnected, setIsConnected] = useState(null)

  const loadEvents = useCallback(async () => {
    try {
      const response = await fetch('/api/events')
      const data = await readResponse(response)

      if (!Array.isArray(data.events)) {
        throw new Error('The server returned an unexpected events response.')
      }

      setEvents(data.events)
      setApiError('')
      setIsConnected(true)
    } catch (error) {
      setApiError(error.message || 'Could not load webhook events. Check that the backend is running.')
      setIsConnected(false)
    } finally {
      setIsLoading(false)
      setIsRefreshing(false)
    }
  }, [])

  useEffect(() => {
    const initialLoadId = window.setTimeout(loadEvents, 0)
    const intervalId = window.setInterval(loadEvents, 3000)
    return () => {
      window.clearTimeout(initialLoadId)
      window.clearInterval(intervalId)
    }
  }, [loadEvents])

  useEffect(() => {
    if (!selectedId) {
      return undefined
    }

    let isCurrent = true

    async function loadEventDetails() {
      try {
        const response = await fetch(`/api/events/${encodeURIComponent(selectedId)}`)
        const data = await readResponse(response)

        if (isCurrent) {
          setSelectedEvent(data.event)
        }
      } catch (error) {
        if (isCurrent) {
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
      </header>

      <main className="dashboard">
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

export default App

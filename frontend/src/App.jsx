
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

async function copyJsonToClipboard(json) {
  try {
    await navigator.clipboard.writeText(json)
  } catch (error) {
    console.error('Could not copy JSON to the clipboard.', error)
    window.alert('Clipboard access is unavailable. Select and copy the JSON manually.')
  }
}

function JsonCodeBlock({ value }) {
  const tokenPattern = /"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\b(?:true|false|null)\b/g
  const parts = []
  let offset = 0
  let tokenIndex = 0

  for (const match of value.matchAll(tokenPattern)) {
    const token = match[0]
    if (match.index > offset) {
      parts.push(value.slice(offset, match.index))
    }

    const isKey = token.startsWith('"') && /^\s*:/.test(value.slice(match.index + token.length))
    let className = 'json-literal'
    if (isKey) {
      className = 'json-key'
    } else if (token.startsWith('"')) {
      className = JSON.parse(token) === '[REDACTED]' ? 'json-redacted' : 'json-string'
    }

    parts.push(<span className={className} key={tokenIndex}>{token}</span>)
    tokenIndex += 1
    offset = match.index + token.length
  }

  if (offset < value.length) {
    parts.push(value.slice(offset))
  }

  return (
    <div className="json-code-well">
      <div className="json-code-toolbar">
        <button
          className="json-copy-button"
          type="button"
          aria-label="Copy JSON"
          onClick={() => copyJsonToClipboard(value)}
        >
          Copy
        </button>
      </div>
      <pre className="json-block">{parts}</pre>
    </div>
  )
}

function validateDestinationUrl(value) {
  if (!value.trim()) return 'Enter a destination URL.'

  let destination
  try {
    destination = new URL(value.trim())
  } catch {
    return 'Enter a valid destination URL, including http:// or https://.'
  }

  if (destination.protocol !== 'http:' && destination.protocol !== 'https:') {
    return 'Destination URLs must use HTTP or HTTPS.'
  }
  if (!destination.hostname) return 'The destination URL must include a hostname.'
  if (destination.username || destination.password) return 'Remove the username and password from the destination URL.'
  if (destination.hash) return 'Remove the fragment from the destination URL.'
  return ''
}

function parseReplacementHeaders(value) {
  if (!value.trim()) return { headers: undefined, error: '' }

  let headers
  try {
    headers = JSON.parse(value)
  } catch {
    return { error: 'Replacement headers must be valid JSON.' }
  }

  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) {
    return { error: 'Replacement headers must be a JSON object.' }
  }

  const normalizedNames = new Set()
  for (const [name, headerValue] of Object.entries(headers)) {
    const normalizedName = name.toLowerCase()
    if (normalizedName !== 'authorization' && normalizedName !== 'x-api-key') {
      return { error: 'Only Authorization and X-API-Key can be replaced.' }
    }
    if (normalizedNames.has(normalizedName)) {
      return { error: 'A replacement header can be supplied only once.' }
    }
    if (typeof headerValue !== 'string' || /[\r\n\0]/.test(headerValue) || /^\[redacted\]$/i.test(headerValue.trim())) {
      return { error: 'Replacement header values must be valid strings.' }
    }
    normalizedNames.add(normalizedName)
  }

  return { headers, error: '' }
}

async function requestInboxList(signal) {
  const data = await apiRequest('/api/dashboard/inboxes', signal ? { signal } : {})
  if (!Array.isArray(data.inboxes)) {
    throw new Error('The backend returned an unexpected inbox list.')
  }
  return data.inboxes
}

function EventDashboard({
  onLogout,
  sessionWarning,
  replayState,
  onReplayStateChange,
  onSessionExpired,
}) {
  const [events, setEvents] = useState([])
  const [selectedId, setSelectedId] = useState(null)
  const [selectedEvent, setSelectedEvent] = useState(null)
  const [isLoading, setIsLoading] = useState(true)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [isDetailLoading, setIsDetailLoading] = useState(false)
  const [apiError, setApiError] = useState('')
  const [detailError, setDetailError] = useState('')
  const [isConnected, setIsConnected] = useState(null)
  const [inboxes, setInboxes] = useState([])
  const [selectedInboxId, setSelectedInboxId] = useState('')
  const [isLoadingInboxes, setIsLoadingInboxes] = useState(true)
  const [inboxError, setInboxError] = useState('')
  const [isCreateFormOpen, setIsCreateFormOpen] = useState(false)
  const [inboxName, setInboxName] = useState('')
  const [isCreatingInbox, setIsCreatingInbox] = useState(false)
  const [createdWebhookUrl, setCreatedWebhookUrl] = useState('')
  const [inboxNotice, setInboxNotice] = useState('')
  const [copyNotice, setCopyNotice] = useState('')
  const eventRequestRef = useRef(null)
  const replayInFlightRef = useRef(false)
  const [destinationUrl, setDestinationUrl] = useState('')
  const [replacementHeadersText, setReplacementHeadersText] = useState('')
  const [replayFormError, setReplayFormError] = useState('')

  const loadInboxes = useCallback(async (signal) => {
    try {
      const loadedInboxes = await requestInboxList(signal)
      setInboxes(loadedInboxes)
      setInboxError('')
    } catch (error) {
      if (signal?.aborted) return
      if (error.status === 401) {
        onSessionExpired()
      } else {
        setInboxError(error.message || 'Could not load inboxes.')
      }
    } finally {
      if (!signal?.aborted) setIsLoadingInboxes(false)
    }
  }, [onSessionExpired])

  useEffect(() => {
    const controller = new AbortController()
    let isCurrent = true

    async function loadInitialInboxes() {
      try {
        const loadedInboxes = await requestInboxList(controller.signal)
        if (isCurrent) {
          setInboxes(loadedInboxes)
          setInboxError('')
        }
      } catch (error) {
        if (!isCurrent || controller.signal.aborted) return
        if (error.status === 401) {
          onSessionExpired()
        } else {
          setInboxError(error.message || 'Could not load inboxes.')
        }
      } finally {
        if (isCurrent) setIsLoadingInboxes(false)
      }
    }

    loadInitialInboxes()
    return () => {
      isCurrent = false
      controller.abort()
    }
  }, [onSessionExpired])

  const loadEvents = useCallback(async () => {
    const controller = new AbortController()
    eventRequestRef.current?.abort()
    eventRequestRef.current = controller

    try {
      const query = selectedInboxId ? `?inboxId=${encodeURIComponent(selectedInboxId)}` : ''
      const data = await apiRequest(`/api/events${query}`, { signal: controller.signal })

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
  }, [selectedInboxId])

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

  function handleInboxChange(event) {
    setSelectedInboxId(event.target.value)
    setSelectedId(null)
    setSelectedEvent(null)
    setDetailError('')
    setCreatedWebhookUrl('')
    setCopyNotice('')
    setInboxNotice('')
    setInboxError('')
  }

  async function handleCreateInbox(event) {
    event.preventDefault()
    const trimmedName = inboxName.trim()
    if (!trimmedName || isCreatingInbox) return

    setIsCreatingInbox(true)
    setInboxError('')
    setInboxNotice('')
    setCreatedWebhookUrl('')
    setCopyNotice('')

    try {
      const data = await apiRequest('/api/dashboard/inboxes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmedName }),
      })
      const createdInbox = data?.inbox
      if (
        !createdInbox
        || typeof createdInbox.id !== 'string'
        || typeof createdInbox.webhookUrl !== 'string'
        || !createdInbox.webhookUrl.startsWith('http')
      ) {
        throw new Error('The backend returned an unexpected inbox response.')
      }

      const { webhookUrl, ...inboxForList } = createdInbox
      setInboxes((current) => [inboxForList, ...current.filter((inbox) => inbox.id !== inboxForList.id)])
      setSelectedInboxId(inboxForList.id)
      setSelectedId(null)
      setSelectedEvent(null)
      setInboxName('')
      setCreatedWebhookUrl(webhookUrl)
      setInboxNotice('Inbox created. Copy its webhook URL now; it is only returned during creation.')
      setIsCreateFormOpen(false)
    } catch (error) {
      if (error.status === 401) {
        onSessionExpired()
      } else if (error.status === 0 || error.status >= 500) {
        setInboxError('The response was lost, so creation may have succeeded. Reload the inbox list before trying again; an inbox token cannot be recovered after creation.')
      } else {
        setInboxError(error.message || 'Could not create the inbox.')
      }
    } finally {
      setIsCreatingInbox(false)
    }
  }

  async function handleCopyWebhookUrl() {
    if (!createdWebhookUrl) return
    try {
      await navigator.clipboard.writeText(createdWebhookUrl)
      setCopyNotice('Webhook URL copied.')
    } catch {
      setCopyNotice('Clipboard access is unavailable. Select and copy the URL above.')
    }
  }

  async function handleReloadInboxes() {
    setIsLoadingInboxes(true)
    await loadInboxes()
  }

  async function handleReplay(event) {
    event.preventDefault()
    if (!selectedEvent || replayInFlightRef.current || replayState?.status === 'running') return

    const trimmedDestination = destinationUrl.trim()
    const destinationError = validateDestinationUrl(trimmedDestination)
    if (destinationError) {
      setReplayFormError(destinationError)
      return
    }

    const parsedHeaders = parseReplacementHeaders(replacementHeadersText)
    if (parsedHeaders.error) {
      setReplayFormError(parsedHeaders.error)
      return
    }

    const eventId = selectedEvent.id
    const requestBody = {
      destinationUrl: trimmedDestination,
      ...(parsedHeaders.headers === undefined ? {} : { replacementHeaders: parsedHeaders.headers }),
    }
    replayInFlightRef.current = true
    setReplayFormError('')
    setDestinationUrl('')
    setReplacementHeadersText('')
    onReplayStateChange({ eventId, status: 'running' })

    try {
      const data = await apiRequest(`/api/dashboard/events/${encodeURIComponent(eventId)}/replays`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
      })

      if (!data?.attempt || typeof data.attempt.status !== 'string') {
        throw new Error('The backend returned an unexpected replay response.')
      }

      onReplayStateChange({ eventId, status: 'complete', attempt: data.attempt })
    } catch (error) {
      const message = error.status === 401
        ? 'Your dashboard session expired. Sign in again to continue.'
        : error.status === 0 || error.status >= 500
          ? 'The replay result could not be confirmed. The destination may have received the request; check before trying again.'
        : error.message || 'The replay request could not be completed.'
      onReplayStateChange({ eventId, status: 'error', error: message })
      if (error.status === 401) onSessionExpired()
    } finally {
      replayInFlightRef.current = false
    }
  }

  async function handleRefresh() {
    setIsRefreshing(true)
    await loadEvents()
  }

  const replayIsRunning = replayState?.status === 'running'
  const selectedReplayState = replayState?.eventId === selectedEvent?.id ? replayState : null
  const selectedInbox = inboxes.find((inbox) => inbox.id === selectedInboxId)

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
        <section className="inbox-manager" aria-label="Inbox management">
          <div className="inbox-manager-heading">
            <div>
              <p className="eyebrow">WEBHOOK INBOXES</p>
              <label htmlFor="inbox-selector">Viewing: {selectedInbox?.name || (selectedInboxId ? 'Selected inbox' : 'All inboxes')}</label>
            </div>
            <div className="inbox-manager-actions">
              <select
                id="inbox-selector"
                value={selectedInboxId}
                onChange={handleInboxChange}
                disabled={isLoadingInboxes}
              >
                <option value="">All inboxes</option>
                {inboxes.map((inbox) => (
                  <option key={inbox.id} value={inbox.id}>{inbox.name || 'Unnamed inbox'}</option>
                ))}
              </select>
              <button
                className="inbox-secondary-button"
                type="button"
                onClick={handleReloadInboxes}
                disabled={isLoadingInboxes}
              >
                {isLoadingInboxes ? 'Loading…' : 'Reload inboxes'}
              </button>
              <button
                className="refresh-button inbox-create-toggle"
                type="button"
                onClick={() => {
                  setIsCreateFormOpen((open) => !open)
                  setInboxError('')
                  setInboxNotice('')
                }}
              >
                {isCreateFormOpen ? 'Cancel' : 'Create inbox'}
              </button>
            </div>
          </div>
          {inboxError && <div className="error-banner inbox-message" role="alert">{inboxError}</div>}
          {isCreateFormOpen && (
            <form className="inbox-create-form" onSubmit={handleCreateInbox}>
              <label htmlFor="new-inbox-name">Inbox name</label>
              <input
                id="new-inbox-name"
                type="text"
                value={inboxName}
                onChange={(event) => setInboxName(event.target.value)}
                maxLength={120}
                placeholder="Payments staging"
                required
                disabled={isCreatingInbox}
              />
              <button className="refresh-button" type="submit" disabled={isCreatingInbox || !inboxName.trim()}>
                {isCreatingInbox ? 'Creating…' : 'Create inbox'}
              </button>
            </form>
          )}
          {inboxNotice && <p className="inbox-notice" role="status">{inboxNotice}</p>}
          {createdWebhookUrl && (
            <div className="webhook-url-card">
              <label htmlFor="created-webhook-url">Webhook URL — copy it now</label>
              <code id="created-webhook-url" className="webhook-url-value">{createdWebhookUrl}</code>
              <button className="inbox-secondary-button" type="button" onClick={handleCopyWebhookUrl}>
                Copy URL
              </button>
              {copyNotice && <span className="copy-notice" role="status">{copyNotice}</span>}
            </div>
          )}
        </section>
        <section className="dashboard-heading">
          <div>
            <p className="eyebrow">INBOX / {selectedInbox?.name || (selectedInboxId ? 'SELECTED' : 'ALL')}</p>
            <h1>Webhook events</h1>
            <p className="subtitle">Capture incoming requests and inspect each inbox's events.</p>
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
            <h3>{selectedInbox ? `No events in ${selectedInbox.name || 'this inbox'} yet` : 'Waiting for your first webhook'}</h3>
            <p>Create an inbox, copy its webhook URL, and send it a POST request to see the captured event here.</p>
            {inboxes.length === 0 && (
              <button className="inbox-empty-create" type="button" onClick={() => setIsCreateFormOpen(true)}>
                Create your first inbox
              </button>
            )}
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
                  <span className="event-inbox-name">
                    {inboxes.find((inbox) => inbox.id === event.inboxId)?.name || `Inbox ${event.inboxId.slice(0, 8)}`}
                  </span>
                  <code className="event-path">{event.path}</code>
                  <span className="payload-preview">{getPayloadPreview(event.body)}</span>
                </button>
              ))}
            </section>

            <section className="detail-panel" aria-label="Selected event details">
              <div className="detail-panel-scroll">{!selectedId ? (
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
                    <JsonCodeBlock value={JSON.stringify(
                      Object.fromEntries(Object.entries(selectedEvent.headers || {}).map(([name, value]) => [
                        name,
                        SENSITIVE_HEADERS.has(name.toLowerCase()) ? '[REDACTED]' : value,
                      ])),
                      null,
                      2,
                    )} />
                  </div>
                  <div className="detail-section">
                    <h3>Request body</h3>
                    <JsonCodeBlock value={JSON.stringify(selectedEvent.body, null, 2) ?? ''} />
                  </div>
                  <div className="detail-section replay-section">
                    <h3>Replay this event</h3>
                    <p className="replay-help">
                      The original method and captured request bytes are replayed. Only Authorization and X-API-Key can be replaced; replacement values are not saved in the event or attempt.
                    </p>
                    <form className="replay-form" onSubmit={handleReplay}>
                      <label htmlFor="replay-destination">Destination URL</label>
                      <input
                        id="replay-destination"
                        type="url"
                        value={destinationUrl}
                        onChange={(event) => setDestinationUrl(event.target.value)}
                        placeholder="https://example.com/webhook"
                        required
                        disabled={replayIsRunning}
                      />
                      <label htmlFor="replay-replacement-headers">Replacement headers (optional JSON)</label>
                      <textarea
                        id="replay-replacement-headers"
                        value={replacementHeadersText}
                        onChange={(event) => setReplacementHeadersText(event.target.value)}
                        placeholder={'{\n  "Authorization": "Bearer …"\n}'}
                        rows={4}
                        spellCheck="false"
                        disabled={replayIsRunning}
                      />
                      {replayFormError && <p className="replay-form-error" role="alert">{replayFormError}</p>}
                      <button
                        className="refresh-button replay-submit"
                        type="submit"
                        disabled={
                          !destinationUrl.trim()
                          || replayIsRunning
                        }
                      >
                        {replayIsRunning
                          ? 'Replay running…'
                          : 'Replay event'}
                      </button>
                    </form>
                    {replayIsRunning && !selectedReplayState && (
                      <p className="replay-pending-note" role="status">Another replay is still running. Wait for it to finish before starting another.</p>
                    )}
                    {selectedReplayState && <ReplayResult replayState={selectedReplayState} />}
                  </div>
                </>
              ) : null}</div>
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

function ReplayResult({ replayState }) {
  if (replayState.status === 'running') {
    return <div className="replay-result replay-pending" role="status">Sending the replay and waiting for the destination response…</div>
  }

  if (replayState.status === 'error') {
    return <div className="replay-result replay-failure" role="alert">{replayState.error}</div>
  }

  const { attempt } = replayState
  if (!attempt) return null

  const succeeded = attempt.status === 'SUCCEEDED'
  const responseBody = typeof attempt.responseBody === 'string' && attempt.responseBody.length > 0
    ? attempt.responseBody
    : 'No response body recorded.'

  return (
    <section className={`replay-result ${succeeded ? 'replay-success' : 'replay-failure'}`} aria-label="Replay result">
      <div className="replay-result-heading">
        <h4>{succeeded ? 'Delivery succeeded' : 'Delivery failed'}</h4>
        <span className="replay-status">{attempt.status}</span>
      </div>
      <dl className="replay-result-grid">
        <div>
          <dt>Attempt ID</dt>
          <dd>{attempt.id || 'Unavailable'}</dd>
        </div>
        <div>
          <dt>HTTP response</dt>
          <dd>{attempt.httpStatus === null || attempt.httpStatus === undefined ? 'No HTTP response received' : attempt.httpStatus}</dd>
        </div>
        <div>
          <dt>Stored response</dt>
          <dd>{attempt.responseBodyTruncated ? 'Truncated' : 'Complete'}</dd>
        </div>
        <div>
          <dt>Duration</dt>
          <dd>{Number.isFinite(attempt.durationMs) ? `${attempt.durationMs} ms` : 'Unavailable'}</dd>
        </div>
        <div>
          <dt>Started</dt>
          <dd>{attempt.startedAt ? formatTimestamp(attempt.startedAt) : 'Unavailable'}</dd>
        </div>
        {attempt.completedAt && (
          <div>
            <dt>Completed</dt>
            <dd>{formatTimestamp(attempt.completedAt)}</dd>
          </div>
        )}
      </dl>
      {attempt.errorCode && (
        <p className="replay-error-detail">Error: <code>{attempt.errorCode}</code></p>
      )}
      {!succeeded && attempt.status === 'HTTP_ERROR' && !attempt.errorCode && (
        <p className="replay-error-detail">The destination returned an unsuccessful HTTP response.</p>
      )}
      <div className="replay-response-body">
        <h5>Response body</h5>
        <pre className="json-block">{responseBody}</pre>
        {attempt.responseBodyTruncated && (
          <p className="replay-truncated">The response body was truncated to fit the storage limit.</p>
        )}
      </div>
    </section>
  )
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
  const [replayState, setReplayState] = useState(null)

  const handleSessionExpired = useCallback(() => {
    setExpiresAt(null)
    setAuthStatus('anonymous')
    setSessionWarning('')
    setAuthError('Your dashboard session expired. Sign in again to continue.')
  }, [])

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
          {replayState?.status === 'running' && (
            <div className="auth-notice" role="status">
              A replay request is still in progress. Sign in and select the same event to see its result; avoid submitting it again while it is running.
            </div>
          )}
          {replayState?.status === 'complete' && (
            <div className="auth-notice" role="status">
              A replay result is available in this tab. Sign in and select its event to view the result.
            </div>
          )}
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
      replayState={replayState}
      onReplayStateChange={setReplayState}
      onSessionExpired={handleSessionExpired}
    />
  )
}

export default App

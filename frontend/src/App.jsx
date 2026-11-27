
import { useEffect, useState } from 'react'
import './App.css'

function App() {
  const [health, setHealth] = useState({ status: 'loading', message: '' })

  useEffect(() => {
    let isCurrent = true

    async function checkBackend() {
      try {
        const response = await fetch('/api/health')
        const data = await response.json()

        if (!response.ok) {
          throw new Error(data.message || 'The backend returned an error.')
        }

        if (isCurrent) {
          setHealth({ status: 'success', message: data.message })
        }
      } catch {
        if (isCurrent) {
          setHealth({
            status: 'error',
            message: 'Could not connect to the backend. Start the backend server and try again.',
          })
        }
      }
    }

    checkBackend()

    return () => {
      isCurrent = false
    }
  }, [])

  return (
    <div className="app">
      <header className="header">
        <h2 className="logo">HookLens</h2>
        <span className="status">Development Mode</span>
      </header>

      <main className="main">
        <h1>Webhook debugging, simplified.</h1>
        <p>
          Capture, inspect, and replay webhooks from one place.
        </p>

        <div className="welcome-card">
          <h2>Welcome to HookLens</h2>
          <p>
            {health.status === 'loading' && 'Checking the backend connection...'}
            {health.status === 'success' && health.message}
            {health.status === 'error' && health.message}
          </p>
          <span className={`badge badge-${health.status}`} role="status" aria-live="polite">
            {health.status === 'loading' && 'Connecting to backend'}
            {health.status === 'success' && 'Backend connected'}
            {health.status === 'error' && 'Backend unavailable'}
          </span>
        </div>
      </main>
    </div>
  )
}

export default App

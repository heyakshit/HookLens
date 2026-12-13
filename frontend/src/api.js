export class ApiRequestError extends Error {
  constructor(message, status = 0) {
    super(message)
    this.name = 'ApiRequestError'
    this.status = status
  }
}

/** Shared same-origin API helper; browser session cookies are sent automatically. */
export async function apiRequest(path, options = {}) {
  let response

  try {
    response = await fetch(path, {
      ...options,
      credentials: 'include',
    })
  } catch {
    throw new ApiRequestError('Could not reach the HookLens backend. Check that it is running.')
  }

  let data = null
  if (response.status !== 204) {
    const responseText = await response.text()
    if (responseText) {
      try {
        data = JSON.parse(responseText)
      } catch {
        if (response.ok) {
          throw new ApiRequestError(`The backend returned an unreadable response (HTTP ${response.status}).`, response.status)
        }
      }
    }
  }

  if (!response.ok) {
    const message = typeof data?.message === 'string'
      ? data.message
      : `The backend request failed (HTTP ${response.status}).`
    throw new ApiRequestError(message, response.status)
  }

  return data
}

import { useEffect } from 'react'
import { useAuthStore, getStoredToken } from '../store/authStore'
import { reconnectSocketAs } from '../socket'
import { API_BASE } from '../apiBase'
import { ApiError, isSessionOver, retryDelayMs } from './sessionRestore'

async function apiCall(path: string, options: RequestInit = {}) {
  // headers go last: spreading options after them would drop Content-Type whenever
  // a caller passes its own headers (Authorization), and the server would see no body
  const res = await fetch(`${API_BASE}/api/auth${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options.headers },
  })
  const data = await res.json()
  if (!res.ok) throw new ApiError(data.error || 'Request failed', res.status)
  return data
}

export function useAuth() {
  const { setAuth, logout, setLoading, token, isAuthenticated, user } = useAuthStore()

  // Auto-login from stored token on mount
  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const restore = async (savedToken: string, attempt = 0) => {
      try {
        const { user } = await apiCall('/me', { headers: { Authorization: `Bearer ${savedToken}` } })
        if (cancelled) return
        // Every screen that uses this hook runs it: only the first one has to log in
        const current = useAuthStore.getState().token
        if (current) {
          if (current === savedToken) useAuthStore.getState().updateUser(user)
          return
        }
        setAuth(user, savedToken)
        reconnectSocketAs(savedToken)
      } catch (err) {
        if (cancelled || useAuthStore.getState().token) return
        if (isSessionOver(err)) {
          useAuthStore.getState().logout()
          return
        }
        // No signal, or the server is waking up: the session is still good, try again
        setLoading(false)
        timer = setTimeout(() => restore(savedToken, attempt + 1), retryDelayMs(attempt))
      }
    }

    getStoredToken().then(savedToken => {
      if (cancelled) return
      if (savedToken) restore(savedToken)
      else setLoading(false)
    })
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [])

  /** Returns the address the confirmation link went to, if an email was given */
  const register = async (username: string, password: string, displayName?: string, email?: string): Promise<string | null> => {
    const { token, user } = await apiCall('/register', {
      method: 'POST',
      body: JSON.stringify({ username, password, displayName, email }),
    })
    setAuth(user, token)
    reconnectSocketAs(token)
    return user.pendingEmail ?? null
  }

  const login = async (username: string, password: string) => {
    const { token, user } = await apiCall('/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    })
    setAuth(user, token)
    reconnectSocketAs(token)
  }

  const loginWithGoogle = async (idToken: string) => {
    const { token, user } = await apiCall('/google', {
      method: 'POST',
      body: JSON.stringify({ idToken }),
    })
    setAuth(user, token)
    reconnectSocketAs(token)
  }

  const handleLogout = async () => {
    if (token) {
      await apiCall('/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {})
    }
    logout()
    reconnectSocketAs(null)
  }

  const updateProfile = async (changes: { displayName?: string; email?: string }): Promise<string | null> => {
    const { user: updatedUser } = await apiCall('/profile', {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(changes),
    })
    // A new email isn't saved yet: it shows up as pendingEmail until confirmed
    const { updateUser } = useAuthStore.getState()
    updateUser({
      displayName: updatedUser.displayName,
      email: updatedUser.email,
      emailVerified: updatedUser.emailVerified,
      pendingEmail: updatedUser.pendingEmail,
    })
    return updatedUser.pendingEmail as string | null
  }

  /** Re-read the profile, e.g. after confirming an email in another tab */
  const refreshUser = async () => {
    const current = useAuthStore.getState().token
    if (!current) return
    const { user: fresh } = await apiCall('/me', { headers: { Authorization: `Bearer ${current}` } })
    useAuthStore.getState().updateUser(fresh)
  }

  return { register, login, loginWithGoogle, logout: handleLogout, updateProfile, refreshUser, isAuthenticated, user, token }
}

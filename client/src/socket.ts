import { io, Socket } from 'socket.io-client'
import { Capacitor } from '@capacitor/core'
import { SERVER_ORIGIN } from './apiBase'

// In dev, Vite proxies /socket.io → localhost:3001
// In production web, Express serves everything on same origin
// On native (Capacitor), connect to the deployed server directly
const SOCKET_URL = Capacitor.isNativePlatform()
  ? SERVER_ORIGIN
  : '/'

export const socket: Socket = io(SOCKET_URL, {
  autoConnect: false,
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 1000,
  reconnectionDelayMax: 5000,
  randomizationFactor: 0.5,
  timeout: 20000,
  transports: ['websocket', 'polling'],
})

// Update auth token on socket (call before connecting or reconnecting)
export function setSocketAuth(token: string | null) {
  socket.auth = token ? { token } : {}
}

/**
 * The server reads the token only at the handshake: after logging in or out,
 * the socket has to connect again to change who it is. Also covers a handshake
 * still in progress (`active`), which went out with the old identity.
 */
export function reconnectSocketAs(token: string | null) {
  setSocketAuth(token)
  if (!socket.active) return
  socket.disconnect()
  socket.connect()
}

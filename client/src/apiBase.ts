import { Capacitor } from '@capacitor/core'

/** The deployed server: the one place its address lives */
export const SERVER_ORIGIN = 'https://dominopr.app'

// On native, API calls need the full server URL
// On web (dev/prod), relative paths work via proxy or same-origin
export const API_BASE = Capacitor.isNativePlatform()
  ? SERVER_ORIGIN
  : (import.meta.env.VITE_API_URL || '')

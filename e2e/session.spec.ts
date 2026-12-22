/**
 * Who the socket is: logging in must reach it without a reload, a failed
 * request must not log anyone out, and the native app must dial the real server.
 */
import { test, expect, Page } from '@playwright/test'

const API = 'http://localhost:3001/api/auth'

async function newAccount(): Promise<{ username: string; token: string }> {
  const username = `e2e${Date.now()}${Math.floor(Math.random() * 100)}`.slice(0, 20)
  const res = await fetch(`${API}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: 'secret123' }),
  })
  expect(res.status).toBe(201)
  return { username, token: (await res.json()).token }
}

/** The server answers a guest with "Login required" and an account with something else. */
const socketIsGuest = (page: Page) => page.evaluate(() => new Promise<boolean | null>(resolve => {
  const { socket } = (window as any).__domino
  const timer = setTimeout(() => resolve(null), 2000)
  socket.once('social:error', (e: { message: string }) => { clearTimeout(timer); resolve(e.message === 'Login required') })
  socket.emit('social:friend_request', { targetUserId: 'nobody' })
}))
const savedToken = (page: Page) => page.evaluate(() => localStorage.getItem('auth_token'))

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('onboarding_done', '1'))
})

test('logging in reaches the open socket without a reload', async ({ page }) => {
  const { username } = await newAccount()
  await page.goto('/auth')
  await page.waitForFunction(() => (window as any).__domino?.socket?.connected)
  expect(await socketIsGuest(page)).toBe(true)
  await page.locator('input').first().fill(username)
  await page.locator('input[type=password]').fill('secret123')
  await page.getByRole('button', { name: 'Entrar', exact: true }).click()
  await page.waitForURL(url => new URL(url).pathname === '/')
  await expect.poll(() => socketIsGuest(page)).toBe(false)
})

test('a failed request keeps the session, and it comes back by itself', async ({ page }) => {
  const { token } = await newAccount()
  await page.goto('/')
  await page.evaluate(t => localStorage.setItem('auth_token', t), token)
  await page.route('**/api/auth/me', r => r.abort())
  await page.reload()
  await page.waitForTimeout(1000)
  expect(await savedToken(page)).toBe(token)

  await page.unroute('**/api/auth/me')
  await expect(page.getByText('Invitado')).toHaveCount(0)
  await expect.poll(() => socketIsGuest(page)).toBe(false)
})

test('a session the server rejects is dropped', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.setItem('auth_token', 'not-a-token'))
  await page.reload()
  await expect.poll(() => savedToken(page)).toBeNull()
})

test('the native app connects to the deployed server', async ({ page }) => {
  // Capacitor takes this bridge as "running inside the Android app"
  await page.addInitScript(() => { (window as any).androidBridge = { postMessage() {} } })
  const hosts = new Set<string>()
  // Nothing leaves this machine: record the address and stop there
  await page.routeWebSocket(/dominopr\.app|railway/, ws => { hosts.add(new URL(ws.url()).host); ws.close() })
  await page.route(/dominopr\.app|railway/, r => { hosts.add(new URL(r.request().url()).host); return r.abort() })
  await page.goto('/')
  await expect.poll(() => [...hosts]).toEqual(['dominopr.app'])
})

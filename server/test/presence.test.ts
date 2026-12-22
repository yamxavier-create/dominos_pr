/** The database going down must never take the process (and every live game) with it. */
import './env' // must stay first: points Prisma at an unreachable DB
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Server } from 'socket.io'
import { PresenceManager } from '../src/presence/PresenceManager'
import { RoomManager } from '../src/game/RoomManager'

test('presence updates with the database down are logged, not thrown', async t => {
  const logged = t.mock.method(console, 'error', () => {})
  const unhandled: unknown[] = []
  const onUnhandled = (err: unknown) => { unhandled.push(err) }
  process.on('unhandledRejection', onUnhandled)
  try {
    const presence = new PresenceManager({ to: () => ({ emit() {} }) } as unknown as Server, new RoomManager({ cleanupIntervalMs: 0 }))
    presence.addSocket('user-ana', 'socket-1')
    presence.notifyStatusChange('user-ana')
    const failures = () => logged.mock.calls.filter(c => String(c.arguments[0]).startsWith('[Presence]')).length
    const deadline = Date.now() + 5000
    while (failures() < 2 && Date.now() < deadline) await new Promise(r => setTimeout(r, 20))
    assert.equal(failures(), 2)
    assert.deepEqual(unhandled, [])
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})

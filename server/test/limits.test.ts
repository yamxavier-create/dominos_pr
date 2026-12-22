/** Abuse limits on the socket layer: guessing room codes and oversized fields. */
import { test, describe, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { Socket } from 'socket.io'
import { setupTestServer, waitFor, collect } from './harness'
import { resetRateLimits } from '../src/auth/rateLimit'
import { clientIp } from '../src/socket/clientIp'

const h = setupTestServer()
beforeEach(() => resetRateLimits())

describe('guessing room codes', () => {
  const miss = async (socket: any) => {
    const error = waitFor(socket, 'room:error')
    socket.emit('room:join', { roomCode: 'NADA000', playerName: 'Eva' })
    return (await error).code
  }

  test('after 10 misses even the right code is refused, also from a new connection', async () => {
    const { roomCode, room } = await h.createLobby([{ name: 'Ana' }])
    const guesser = await h.connect()
    for (let i = 0; i < 10; i++) assert.equal(await miss(guesser), 'ROOM_NOT_FOUND')

    for (const socket of [guesser, await h.connect()]) {
      const error = waitFor(socket, 'room:error')
      socket.emit('room:join', { roomCode, playerName: 'Eva' })
      assert.equal((await error).code, 'TOO_MANY_ATTEMPTS')
    }
    assert.equal(room.players.length, 1)
  })

  test('a full room counts as a miss: it answers the same as a wrong code', async () => {
    const { roomCode } = await h.createLobby()
    const guesser = await h.connect()
    for (let i = 0; i < 10; i++) {
      const error = waitFor(guesser, 'room:error')
      guesser.emit('room:join', { roomCode, playerName: 'Eva' })
      assert.equal((await error).code, 'ROOM_NOT_FOUND')
    }
    assert.equal(await miss(guesser), 'TOO_MANY_ATTEMPTS')
  })

  test('a few typos never lock a player out, and seat owners can still come back', async () => {
    const { roomCode, seats } = await h.createLobby([{ name: 'Ana' }, { name: 'Beto' }])
    const player = await h.connect()
    for (let i = 0; i < 3; i++) await miss(player)
    const joined = waitFor(player, 'room:joined')
    player.emit('room:join', { roomCode, playerName: 'Eva' })
    assert.equal((await joined).roomCode, roomCode)

    for (let i = 0; i < 7; i++) await miss(await h.connect())
    await h.dropSeat(seats[1])
    const back = await h.connect()
    const again = waitFor(back, 'room:joined')
    back.emit('room:rejoin', { roomCode, reconnectToken: seats[1].reconnectToken })
    assert.equal((await again).myPlayerIndex, 1)
  })
})

test('codes stay at 8 characters or less', async () => {
  for (let i = 0; i < 30; i++) {
    const { roomCode } = await h.createLobby([{ name: 'Ana' }])
    assert.match(roomCode, /^[A-Z]{3,5}\d{3}$/)
  }
})

describe('the address attempts are counted by', () => {
  const socket = (headers: Record<string, string>) => ({ handshake: { headers, address: '10.0.0.1' } }) as unknown as Socket

  test('in production it is the one Cloudflare reports, not what the client wrote', () => {
    assert.equal(clientIp(socket({ 'cf-connecting-ip': '1.1.1.1', 'x-forwarded-for': '6.6.6.6, 2.2.2.2' }), true), '1.1.1.1')
    assert.equal(clientIp(socket({ 'x-forwarded-for': '6.6.6.6, 2.2.2.2' }), true), '2.2.2.2')
    assert.equal(clientIp(socket({}), true), '10.0.0.1')
  })

  test('without a proxy in front the headers are ignored', () => {
    assert.equal(clientIp(socket({ 'cf-connecting-ip': '6.6.6.6' }), false), '10.0.0.1')
  })
})

describe('oversized fields', () => {
  test('names are cut to 20 characters', async () => {
    const host = await h.connect()
    const created = waitFor(host, 'room:created')
    host.emit('room:create', { playerName: 'A'.repeat(5000), gameMode: 'modo200' })
    const { roomCode, room } = await created
    assert.equal(room.players[0].name, 'A'.repeat(20))

    const guest = await h.connect()
    const joined = waitFor(guest, 'room:joined')
    guest.emit('room:join', { roomCode, playerName: 'B'.repeat(5000) })
    assert.equal((await joined).room.players[1].name.length, 20)
  })

  test('a chat message needs a known type', async () => {
    const { seats, room } = await h.createLobby([{ name: 'Ana' }, { name: 'Beto' }])
    const heard = collect(seats[1].socket)
    for (const type of [undefined, 'html', { junk: 'x' }]) seats[0].socket.emit('chat:send', { message: 'hola', type })
    seats[0].socket.emit('chat:send', { message: { a: 1 }, type: 'text' })
    assert.ok(!(await heard).includes('chat:message'))
    assert.equal(room.chatHistory.length, 0)

    const got = waitFor(seats[1].socket, 'chat:message')
    seats[0].socket.emit('chat:send', { message: 'hola', type: 'text' })
    assert.equal((await got).content, 'hola')
  })
})

/** Starting the next game: the host's button and the rematch vote share one path. */
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { setupTestServer, waitFor, sleep, FOUR_PLAYERS } from './harness'

const h = setupTestServer()

async function votedRematch(mode: string) {
  const game = await h.startFourPlayerGame(FOUR_PLAYERS, mode)
  game.room.game!.phase = 'game_end'
  const accepted = waitFor(game.seats[0].socket, 'game:rematch_accepted')
  for (const s of game.seats) s.socket.emit('game:rematch_vote', { roomCode: game.roomCode })
  await accepted
  return game
}

describe('rematch', { concurrency: false }, () => {
  test('in Torneo the first turn has its clock', async () => {
    const { room, seats } = await votedRematch('torneo')
    const oldTurn = room.game!.turnId
    await waitFor(seats[0].socket, 'game:started', 4000)
    await sleep(50)
    assert.ok(room.game!.turnDeadline! > Date.now())
    assert.ok(room.game!.turnId > oldTurn, 'a clock from the last game must not play this turn')
  })

  test('does not deal again if the host already started the next game', async () => {
    const { roomCode, room, seats } = await votedRematch('modo500')
    const started = waitFor(seats[0].socket, 'game:started')
    seats[0].socket.emit('game:next_game', { roomCode })
    await started
    const { matchId } = room.game!
    const hands = JSON.stringify(room.game!.players.map(p => p.tiles))
    await sleep(2300)
    assert.equal(room.game!.matchId, matchId)
    assert.equal(JSON.stringify(room.game!.players.map(p => p.tiles)), hands)
  })

  test('does not start if a player dropped during the countdown', async () => {
    const { room, seats } = await votedRematch('modo500')
    const cancelled = waitFor(seats[0].socket, 'game:rematch_cancelled')
    await h.dropSeat(seats[3])
    await cancelled
    await sleep(2300)
    assert.equal(room.game!.phase, 'game_end')
  })
})

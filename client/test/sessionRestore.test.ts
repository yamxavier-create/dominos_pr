import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { ApiError, isSessionOver, retryDelayMs } from '../src/hooks/sessionRestore'

describe('session restore', () => {
  test('only the server saying so ends the session', () => {
    assert.equal(isSessionOver(new ApiError('Session expired', 401)), true)
    assert.equal(isSessionOver(new ApiError('User not found', 404)), true)
    assert.equal(isSessionOver(new ApiError('Internal server error', 500)), false)
    assert.equal(isSessionOver(new ApiError('Bad gateway', 502)), false)
    assert.equal(isSessionOver(new TypeError('Failed to fetch')), false)
    assert.equal(isSessionOver(new SyntaxError('Unexpected token <')), false)
  })

  test('retries back off up to 30 seconds', () => {
    assert.deepEqual([0, 1, 2, 3, 4, 20].map(retryDelayMs), [2000, 4000, 8000, 16000, 30000, 30000])
  })
})

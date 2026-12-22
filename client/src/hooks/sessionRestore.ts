/** An answer from the server that isn't a success. A network failure is a plain error, without a status. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

/** Only the server can end a session. Being offline, or the server failing, says nothing about it. */
export function isSessionOver(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 401 || err.status === 404)
}

/** 2s, 4s, 8s… up to 30s between attempts */
export function retryDelayMs(attempt: number): number {
  return Math.min(2000 * 2 ** attempt, 30_000)
}

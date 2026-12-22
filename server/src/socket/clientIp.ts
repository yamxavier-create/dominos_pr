import { Socket } from 'socket.io'

/**
 * The player's address, to count attempts per person. In production every
 * request comes through Cloudflare, which overwrites CF-Connecting-IP, so a
 * client can't forge it. Elsewhere the header proves nothing and is ignored.
 */
export function clientIp(socket: Socket, trustProxy = process.env.NODE_ENV === 'production'): string {
  const { headers, address } = socket.handshake
  if (!trustProxy) return address
  const cloudflare = headers['cf-connecting-ip']
  if (typeof cloudflare === 'string' && cloudflare) return cloudflare
  // The last hop is the only entry the client can't write
  const forwarded = headers['x-forwarded-for']
  const hops = (Array.isArray(forwarded) ? forwarded.join(',') : forwarded ?? '').split(',')
  return hops[hops.length - 1].trim() || address
}

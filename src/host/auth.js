/**
 * Request trust fence compatible with DSH Desktop (dsh-app:// + signed cookie),
 * DSH Web (loopback + same-origin), and DSH 0.2/0.3 connection admission.
 */

function isIPv4Loopback(v4) {
  const parts = v4.split('.')
  return parts.length === 4 && parts[0] === '127' && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)
}

export function isLoopbackAddress(address) {
  if (typeof address !== 'string') return false
  const norm = address.toLowerCase()
  if (norm === '::1') return true
  if (norm.startsWith('::ffff:')) return isIPv4Loopback(norm.slice(7))
  return isIPv4Loopback(norm)
}

function isLoopbackHostname(hostname) {
  return hostname === 'localhost' || hostname === '[::1]' || isIPv4Loopback(hostname)
}

/**
 * Check whether an incoming HTTP request is trusted to access meeting-notes APIs.
 * @param {import('node:http').IncomingMessage} req
 * @param {() => any} getConnection
 */
export function isTrustedRequest(req, getConnection) {
  const connection = typeof getConnection === 'function' ? getConnection() : undefined
  if (connection) {
    try {
      if (typeof connection.admit === 'function') {
        const admission = connection.admit(req)
        if (admission && admission.rejection === undefined && 'peer' in admission && admission.peer !== undefined) {
          return true
        }
      } else if (typeof connection.requestRejection === 'function' && connection.requestRejection(req) === undefined) {
        return true
      }
    } catch {
      // Fall through to loopback checks below.
    }
  }

  // Fallback for direct loopback requests (DSH web or local test servers)
  if (!isLoopbackAddress(req.socket?.remoteAddress)) return false
  if (req.headers['x-forwarded-for'] !== undefined || req.headers['cf-connecting-ip'] !== undefined) {
    return false
  }
  const host = req.headers.host
  if (typeof host !== 'string') return false
  let hostUrl
  try {
    hostUrl = new URL(`http://${host}`)
  } catch {
    return false
  }
  if (!isLoopbackHostname(hostUrl.hostname)) return false
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = req.headers.origin
  if (origin === undefined) return true
  try {
    const originUrl = new URL(origin)
    if (originUrl.protocol === 'dsh-app:') return true
    return originUrl.host === hostUrl.host
  } catch {
    return false
  }
}

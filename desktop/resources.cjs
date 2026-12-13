const { readFile } = require('node:fs/promises')
const path = require('node:path')

const ORIGIN = 'margin://app/'
const ENTRY = `${ORIGIN}index.html`
const MIME = {
  '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.wasm': 'application/wasm',
  '.bcmap': 'application/octet-stream', '.pfb': 'application/octet-stream',
}
const policy = [
  "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "worker-src 'self' blob:", "font-src 'self' data: blob:", "img-src 'self' data: blob:",
  "connect-src 'self' data: blob:", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'",
].join('; ')

// Serve just the built page and Vite assets, not arbitrary file:// URLs. No
// percent-decoding, query strings, path separators in filenames, or dot traversal.
function resource(url) {
  if (!url.startsWith(ORIGIN)) return null
  const name = url.slice(ORIGIN.length)
  if (url === ENTRY) return { name, type: 'text/html; charset=utf-8' }
  if (!/^(?:assets\/)?[a-z\d_-][a-z\d_.-]*$/i.test(name)) return null
  const type = MIME[path.extname(name)]
  return type ? { name, type } : null
}

async function serve(request) {
  const asset = resource(request.url)
  if (!asset || request.method !== 'GET') return new Response(null, { status: 403 })
  try {
    const data = await readFile(path.join(__dirname, '..', 'dist', asset.name))
    return new Response(data, { headers: {
      'Content-Type': asset.type,
      'Content-Security-Policy': policy,
      'X-Content-Type-Options': 'nosniff',
    } })
  } catch {
    return new Response(null, { status: 404 })
  }
}

module.exports = { ENTRY, resource, serve }

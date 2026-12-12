import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

// Only the exact HTTPS URL pinned by SUB_SHA256 can be requested.
function validTarget(value) {
  if (!value || !value.startsWith('https://') || /[\s#]/.test(value)) return false;
  try {
    const u = new URL(value);
    return u.href === value && !u.port && !u.username && !u.password && u.hostname.includes('.');
  } catch {
    return false;
  }
}
const limit = 8 * 1024 * 1024;
const timeout = 14_000;
const pass = [
  'content-type', 'subscription-userinfo', 'profile-update-interval',
  'profile-title', 'profile-web-page-url', 'content-disposition'
];

export function digest(url) {
  if (!validTarget(url)) throw new Error('Invalid subscription URL');
  return createHash('sha256').update(url, 'utf8').digest('hex');
}

async function readLimited(response) {
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw new Error('too large');
  }
  const parts = [];
  let total = 0;
  for await (const part of response.body) {
    total += part.byteLength;
    if (total > limit) throw new Error('too large');
    parts.push(part);
  }
  return Buffer.concat(parts, total);
}

export function buildService(expectedHash, request = fetch) {
  if (!/^[0-9a-f]{64}$/.test(expectedHash ?? '')) {
    throw new Error('Set SUB_SHA256 before starting');
  }
  const expected = Buffer.from(expectedHash, 'hex');
  const server = createServer({ maxHeaderSize: 4096 }, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const end = (status, message = '') => {
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(message);
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      return end(405);
    }
    if (req.url === '/' || req.url === '/healthz') return end(200, 'ok');
    if (!req.url.startsWith('/api?') || req.url.length > 1024 || req.url.includes('#')) {
      return end(404);
    }
    const query = new URLSearchParams(req.url.slice(5));
    if (query.getAll('url').length !== 1 || query.getAll('ua').length > 1 ||
        [...query.keys()].some(k => k !== 'url' && k !== 'ua')) return end(400);
    const target = query.get('url');
    if (!validTarget(target) || !timingSafeEqual(expected, Buffer.from(digest(target), 'hex'))) {
      return end(403, 'source denied');
    }
    // Only Clash Meta subscriptions are supported.
    if (query.has('ua') && query.get('ua') !== 'clash.meta') {
      return end(400, 'expected clash.meta');
    }

    const signal = AbortSignal.timeout(timeout);
    try {
      const upstream = await request(target, {
        method: req.method, redirect: 'manual', signal,
        headers: { 'User-Agent': 'clash.meta', Accept: '*/*' }
      });
      if (upstream.status !== 200) {
        await upstream.body?.cancel();
        const code = upstream.status >= 400 && upstream.status <= 599 ? upstream.status : 502;
        return end(code, 'upstream HTTP ' + upstream.status);
      }
      const head = req.method === 'HEAD';
      const body = head ? null : await readLimited(upstream);
      // The provider labels valid YAML text/html. Check its content, not its MIME type.
      if (!head && (!body.length || !/^proxies\s*:/m.test(body.toString('utf8')))) {
        return end(502, 'expected a Clash subscription');
      }
      for (const key of pass) {
        const value = upstream.headers.get(key);
        if (value) res.setHeader(key, value);
      }
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.writeHead(200);
      res.end(body);
    } catch {
      if (!res.headersSent) end(signal.aborted ? 504 : 502, 'upstream unavailable');
      else res.destroy();
    }
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 20_000;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || '3000');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
  const service = buildService(process.env.SUB_SHA256);
  service.listen(port, '0.0.0.0', () => console.log('Listening on port ' + port));
  process.once('SIGTERM', () => service.close());
}

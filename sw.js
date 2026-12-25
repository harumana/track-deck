/* TRACK DECK service worker
   - 앱 껍데기는 오프라인 캐시
   - /_drive/<source>/<file> 는 구글 드라이브로 토큰을 붙여 Range 그대로 중계 (시크 가능)
   - 이전 이름(DRAMA BOX)의 캐시와 지난 버전 캐시는 활성화 때 정리한다.
     (같은 오리진의 다른 앱 캐시는 건드리지 않는다)
*/
const VERSION = '2.5.0';
const CACHE_PREFIX = 'track-deck-';
const LEGACY_PREFIXES = ['drama-box-'];
const CACHE = `${CACHE_PREFIX}v${VERSION}`;
const SHELL = [
  './',
  './index.html',
  './css/app.css',
  './js/theme-boot.js',
  './js/app.js',
  './js/store.js',
  './js/drive.js',
  './js/player.js',
  './js/ui.js',
  './js/cache.js',
  './js/id3.js',
  './js/sample.js',
  './data/cast.json',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/favicon-32.png',
  './icons/apple-touch-icon.png',
];

const tokens = new Map();

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((c) => Promise.allSettled(SHELL.map((u) => c.add(new Request(u, { cache: 'reload' })))))
      .then(() => self.skipWaiting())
  );
});

const ours = (k) => k === CACHE || k.startsWith(CACHE_PREFIX) || LEGACY_PREFIXES.some((p) => k.startsWith(p));

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && ours(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'trackdeck-token' && data.sourceId) {
    if (data.token) tokens.set(data.sourceId, data.token);
    else tokens.delete(data.sourceId);
  }
});

async function askToken(sourceId, force = false) {
  if (!force && tokens.get(sourceId)) return tokens.get(sourceId);
  if (force) tokens.delete(sourceId);
  let list = [];
  try { list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true }); } catch { list = []; }
  for (const client of list) {
    const token = await new Promise((resolve) => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => resolve(''), 2500);
      channel.port1.onmessage = (e) => { clearTimeout(timer); resolve((e.data && e.data.token) || ''); };
      try {
        client.postMessage({ type: 'trackdeck-token-request', sourceId, force }, [channel.port2]);
      } catch {
        clearTimeout(timer);
        resolve('');
      }
    });
    if (token) { tokens.set(sourceId, token); return token; }
  }
  return '';
}

async function proxyDrive(request, url) {
  const parts = url.pathname.split('/');
  const at = parts.indexOf('_drive');
  const sourceId = at >= 0 ? decodeURIComponent(parts[at + 1] || '') : '';
  const fileId = at >= 0 ? decodeURIComponent(parts[at + 2] || '') : '';
  if (!sourceId || !fileId) return new Response('bad request', { status: 400 });

  const range = request.headers.get('Range') || '';
  const makeHeaders = (token) => {
    const h = new Headers();
    h.set('Authorization', `Bearer ${token}`);
    if (range) h.set('Range', range);
    return h;
  };

  let token = await askToken(sourceId, false);
  if (!token) return new Response('no token', { status: 401, headers: { 'Content-Type': 'text/plain' } });

  const target = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`;
  let upstream;
  try {
    upstream = await fetch(target, { headers: makeHeaders(token), cache: 'no-store' });
    if (upstream.status === 401) {
      // 만료된 토큰 — 페이지에 강제 갱신을 요청하고 새 토큰으로 한 번 더 시도한다
      token = await askToken(sourceId, true);
      if (token) upstream = await fetch(target, { headers: makeHeaders(token), cache: 'no-store' });
      if (!upstream || upstream.status === 401) tokens.delete(sourceId);
    }
  } catch (e) {
    return new Response('upstream error', { status: 502 });
  }

  const headers = new Headers();
  for (const key of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
    const v = upstream.headers.get(key);
    if (v) headers.set(key, v);
  }
  if (!headers.has('accept-ranges')) headers.set('accept-ranges', 'bytes');
  if (!headers.has('content-type')) headers.set('content-type', 'application/octet-stream');

  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith('/sw.js')) return;

  if (url.pathname.includes('/_drive/')) {
    event.respondWith(proxyDrive(req, url));
    return;
  }

  event.respondWith(
    fetch(new Request(req, { cache: 'no-cache' }))
      .then((res) => {
        if (res && res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(async () => {
        const hit = await caches.match(req, { ignoreSearch: true });
        if (hit) return hit;
        if (req.mode === 'navigate') {
          const shell = await caches.match('./index.html', { ignoreSearch: true });
          if (shell) return shell;
        }
        return new Response('오프라인 상태예요.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      })
  );
});

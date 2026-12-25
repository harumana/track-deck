/**
 * TRACK DECK(트랙덱) — Google Drive 연결. (구 DRAMA BOX)
 *
 * - 여러 구글 계정을 동시에 연결한다 (계정마다 토큰·이메일을 따로 보관)
 * - 로그인 없이 '공개 폴더 + API 키' 모드도 지원한다
 * - 재생은 Service Worker 프록시(/_drive/...)가 토큰을 붙여 Range 요청을 그대로 넘긴다
 *   → 시크(구간 이동)가 된다. 공개 폴더는 API 키가 붙은 직결 URL로 재생한다.
 *
 * 토큰/키/폴더 ID는 이 기기의 localStorage에만 있고 저장소(repo)에는 없다.
 */

export const API = 'https://www.googleapis.com/drive/v3';
export const DEFAULT_CLIENT_ID = '913725697175-67u6qe3r7nl33hhcknfsr4n4svmdfs4g.apps.googleusercontent.com';
export const SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
export const FOLDER_MIME = 'application/vnd.google-apps.folder';

const AUDIO_RE = /\.(mp3|m4a|m4b|aac|flac|wav|ogg|oga|opus|wma|aiff?|mpeg|mpg)$/i;
const FIELDS = 'nextPageToken, files(id,name,mimeType,size,createdTime,modifiedTime,parents,driveId,thumbnailLink)';

export const BASE = location.pathname.replace(/\/[^/]*$/, '/');
export const SW_STREAM = BASE + '_drive/';

export class NeedsAuth extends Error {
  constructor(message = '구글 계정 연결이 필요해요.') { super(message); this.name = 'NeedsAuth'; }
}
export class DriveError extends Error {
  constructor(message, status) { super(message); this.name = 'DriveError'; this.status = status; }
}

export const isFolder = (f) => f && f.mimeType === FOLDER_MIME;
export function isAudio(f) {
  if (!f || isFolder(f)) return false;
  if (String(f.mimeType || '').startsWith('audio/')) return true;
  return AUDIO_RE.test(f.name || '');
}
export function isImage(f) {
  if (!f || isFolder(f)) return false;
  if (String(f.mimeType || '').startsWith('image/')) return true;
  return /\.(png|jpe?g|webp|gif|avif|heic)$/i.test(f.name || '');
}

/** Drive 썸네일 링크(기본 =s220)를 카드·플레이어에 쓸 고해상도(=s600)로 바꾼다 */
export function hiResThumb(url, size = 600) {
  const raw = String(url || '').trim();
  if (!/^https:\/\//i.test(raw)) return '';
  return raw
    .replace(/(=s)\d+(-[a-z]+)?$/i, (m, p, suf) => `${p}${size}${suf || ''}`)
    .replace(/(=w)\d+(-h)\d+/i, (m, a, b) => `${a}${size}${b}${size}`);
}

export function extractFolderId(input) {
  const text = String(input || '').trim();
  if (!text) return '';
  const patterns = [
    /\/folders\/([a-zA-Z0-9_-]{10,})/,
    /[?&]id=([a-zA-Z0-9_-]{10,})/,
    /\/d\/([a-zA-Z0-9_-]{10,})/,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m) return m[1];
  }
  const bare = text.match(/^([a-zA-Z0-9_-]{10,})$/);
  return bare ? bare[1] : '';
}

function qs(params) {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') u.set(k, v);
  }
  return u.toString();
}

export class DriveHub {
  constructor(store) {
    this.store = store;
    this.clientId = DEFAULT_CLIENT_ID;
    this.tokenClient = null;
    this.gisPromise = null;
    this.chain = Promise.resolve();     // 토큰 요청은 한 번에 하나씩
    this.sw = null;
    this.onTokenChanged = null;         // 토큰 갱신·재연결·해제를 화면에 알린다 (실패했던 커버 다시 불러오기용)
    this._bindSW();
  }

  _notifyToken(sourceId) {
    if (typeof this.onTokenChanged !== 'function') return;
    try { this.onTokenChanged(sourceId); } catch {}
  }

  /* ---------- service worker token bridge ---------- */
  _bindSW() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.addEventListener('message', async (event) => {
      const data = event.data || {};
      if (data.type !== 'trackdeck-token-request') return;
      const port = event.ports && event.ports[0];
      let token = '';
      try {
        const src = this.store.source(data.sourceId);
        if (src) token = await this.tokenFor(data.sourceId, { force: !!data.force });
      } catch {}
      if (port) port.postMessage({ token });
    });
  }

  async swReady() {
    if (!('serviceWorker' in navigator)) return null;
    try {
      this.sw = await navigator.serviceWorker.ready;
    } catch {}
    return this.sw;
  }

  async pushToken(source) {
    if (!source) return;
    if (!('serviceWorker' in navigator)) return;
    let reg = this.sw;
    if (!reg) {
      reg = await Promise.race([
        navigator.serviceWorker.ready.catch(() => null),
        new Promise((resolve) => setTimeout(() => resolve(null), 2500)),
      ]);
      if (reg) this.sw = reg;
    }
    const worker = (reg && reg.active) || navigator.serviceWorker.controller;
    if (!worker) {
      // SW가 아직 활성화 전이면 controller가 잡히는 순간 한 번 더 보낸다
      try {
        navigator.serviceWorker.addEventListener('controllerchange', () => {
          const src = this.store.source(source.id);
          if (src) this.pushToken(src);
        }, { once: true });
      } catch {}
      return;
    }
    try { worker.postMessage({ type: 'trackdeck-token', sourceId: source.id, token: source.token || '' }); } catch {}
  }

  /* ---------- Google Identity ---------- */
  loadGis() {
    if (window.google?.accounts?.oauth2) return Promise.resolve();
    if (this.gisPromise) return this.gisPromise;
    this.gisPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true; s.defer = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new DriveError('구글 로그인 스크립트를 불러오지 못했어요. 네트워크를 확인해 주세요.'));
      document.head.appendChild(s);
    });
    return this.gisPromise;
  }

  async client() {
    await this.loadGis();
    if (!this.tokenClient) {
      this.tokenClient = window.google.accounts.oauth2.initTokenClient({
        client_id: this.clientId,
        scope: SCOPE,
        callback: () => {},
      });
    }
    return this.tokenClient;
  }

  _requestToken({ prompt = '', hint = '' } = {}) {
    const run = async () => {
      const client = await this.client();
      return new Promise((resolve, reject) => {
        client.callback = (resp) => {
          if (resp?.access_token) {
            resolve({
              token: resp.access_token,
              expiresAt: Date.now() + Number(resp.expires_in || 3500) * 1000,
            });
          } else {
            reject(new NeedsAuth(resp?.error === 'access_denied' ? '연결을 취소했어요.' : '구글 계정 연결에 실패했어요.'));
          }
        };
        client.error_callback = (err) => {
          if (err?.type === 'popup_closed') reject(new NeedsAuth('로그인 창을 닫았어요.'));
          else reject(new NeedsAuth(err?.message || '구글 계정 연결에 실패했어요.'));
        };
        const override = { prompt };
        if (hint) override.login_hint = hint;
        try { client.requestAccessToken(override); } catch (e) { reject(e); }
      });
    };
    const next = this.chain.then(run, run);
    this.chain = next.catch(() => {});
    return next;
  }

  /** 새 계정 연결 — 계정 선택 창을 띄우고 이메일까지 확인한다 */
  async connectAccount() {
    const { token, expiresAt } = await this._requestToken({ prompt: 'select_account' });
    const info = await this.about(token);
    return { token, expiresAt, email: info.email, name: info.name };
  }

  async about(token) {
    const res = await fetch(`${API}/about?${qs({ fields: 'user(emailAddress,displayName)' })}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return { email: '', name: '' };
    const json = await res.json().catch(() => ({}));
    return { email: json?.user?.emailAddress || '', name: json?.user?.displayName || '' };
  }

  _connected(source) {
    return !!(source.token && Date.now() < source.expiresAt - 30_000);
  }

  /** 유효한 토큰 확보 — 만료거나 force(401 응답)면 조용히 갱신, 그래도 안 되면 재연결 필요 */
  async tokenFor(sourceId, { force = false } = {}) {
    const source = this.store.source(sourceId);
    if (!source || source.kind !== 'oauth') throw new NeedsAuth('계정 연결 정보를 찾을 수 없어요.');
    if (!force && this._connected(source)) return source.token;
    try {
      const { token, expiresAt } = await this._requestToken({ prompt: '', hint: source.email || '' });
      this.store.updateSource(source.id, { token, expiresAt });
      if (!source.email) {
        const info = await this.about(token);
        if (info.email) this.store.updateSource(source.id, { email: info.email, name: info.name });
      }
      await this.pushToken(this.store.source(source.id));
      this._notifyToken(source.id);
      return token;
    } catch (e) {
      if (!(e instanceof NeedsAuth)) throw e;
    }
    throw new NeedsAuth('연결이 만료됐어요. 드라이브 탭에서 다시 연결해 주세요.');
  }

  /** 사용자가 직접 '다시 연결'을 누를 때 */
  async reconnect(sourceId) {
    const source = this.store.source(sourceId);
    const { token, expiresAt } = await this._requestToken({ prompt: 'select_account', hint: source?.email || '' });
    const info = await this.about(token);
    this.store.updateSource(sourceId, {
      token, expiresAt,
      email: info.email || source.email,
      name: info.name || source.name,
    });
    await this.pushToken(this.store.source(sourceId));
    this._notifyToken(sourceId);
    return this.store.source(sourceId);
  }

  disconnectAccount(sourceId) {
    const source = this.store.source(sourceId);
    if (!source) return;
    try {
      if (source.token && window.google?.accounts?.oauth2) window.google.accounts.oauth2.revoke(source.token);
    } catch {}
    this.store.updateSource(sourceId, { token: '', expiresAt: 0 });
    this.pushToken(this.store.source(sourceId));
    this._notifyToken(sourceId);
  }

  async restoreTokens() {
    for (const s of this.store.sources) {
      if (s.kind === 'oauth' && this._connected(s)) await this.pushToken(s);
    }
  }

  /* ---------- requests ---------- */
  async api(source, url, { method = 'GET', body, headers = {} } = {}) {
    const h = new Headers(headers);
    let target = url;
    // 공유 드라이브(Shared Drive) 안의 파일·폴더도 읽으려면 모든 요청에 이 값이 필요하다.
    // (없으면 403 "The supportsAllDrives parameter was not set to true.")
    if (!/[?&]supportsAllDrives=/.test(target)) {
      target += (target.includes('?') ? '&' : '?') + 'supportsAllDrives=true';
    }
    if (source.kind === 'public') {
      const key = source.apiKey || '';
      if (!key) throw new DriveError('API 키가 필요해요.', 400);
      target += (target.includes('?') ? '&' : '?') + qs({ key });
    } else {
      let token = await this.tokenFor(source.id);
      h.set('Authorization', `Bearer ${token}`);
    }
    let res = await fetch(target, { method, headers: h, body });
    if (res.status === 401 && source.kind === 'oauth') {
      const token = await this.tokenFor(source.id, { force: true });
      h.set('Authorization', `Bearer ${token}`);
      res = await fetch(target, { method, headers: h, body });
    }
    if (!res.ok) {
      let msg = '';
      try { msg = (await res.json())?.error?.message || ''; } catch {}
      if (res.status === 404) msg = msg || '폴더를 찾을 수 없어요. 공유 설정과 링크를 확인해 주세요.';
      if (res.status === 403) msg = msg || '접근 권한이 없어요. 폴더가 이 계정에 공유되어 있는지 확인해 주세요.';
      if (res.status === 401) throw new NeedsAuth('연결이 만료됐어요. 다시 연결해 주세요.');
      throw new DriveError(msg || `드라이브 요청 실패 (${res.status})`, res.status);
    }
    return res;
  }

  async listFolder(source, folderId) {
    const out = [];
    let pageToken = '';
    do {
      const url = `${API}/files?${qs({
        q: `'${String(folderId).replace(/'/g, "\\'")}' in parents and trashed = false`,
        fields: FIELDS,
        pageSize: '1000',
        orderBy: 'name_natural',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
        pageToken,
      })}`;
      const res = await this.api(source, url);
      const json = await res.json().catch(() => ({}));
      out.push(...(json.files || []));
      pageToken = json.nextPageToken || '';
    } while (pageToken);
    return out;
  }

  async getFolderName(source, folderId) {
    try {
      const res = await this.api(source, `${API}/files/${encodeURIComponent(folderId)}?${qs({ fields: 'id,name', supportsAllDrives: 'true' })}`);
      const json = await res.json();
      return json.name || '';
    } catch { return ''; }
  }

  /* ---------- playback urls ---------- */
  streamUrl(source, fileId) {
    if (source.kind === 'public') {
      return `${API}/files/${encodeURIComponent(fileId)}?${qs({ alt: 'media', key: source.apiKey, supportsAllDrives: 'true' })}`;
    }
    return `${SW_STREAM}${encodeURIComponent(source.id)}/${encodeURIComponent(fileId)}`;
  }

  imageUrl(source, fileId) {
    return this.streamUrl(source, fileId);
  }

  /** 토큰이 필요한 파일을 앱에서 직접 내려받을 때 (폴백·백업용) */
  async blob(source, fileId) {
    const res = await this.api(source, `${API}/files/${encodeURIComponent(fileId)}?${qs({ alt: 'media', supportsAllDrives: 'true' })}`);
    return res.blob();
  }

  /**
   * 파일의 일부 구간만 Range 요청으로 받는다 (v2.3 — MP3 내장 커버의 ID3v2 헤더·태그 읽기용).
   * start·end는 0부터 세는 바이트 위치(양끝 포함). 50~150MB 파일 전체를 받는 일이 없도록
   * 서버가 Range를 무시하고 200으로 전체를 보내더라도 필요한 길이만큼만 읽고 스트림을 끊는다.
   */
  async fetchMediaRange(source, fileId, start, end) {
    if (!source || !fileId) throw new DriveError('파일 정보를 찾을 수 없어요.', 400);
    const from = Math.max(0, Number(start) || 0);
    const to = Math.max(from, Number(end) || from);
    const want = to - from + 1;
    const url = `${API}/files/${encodeURIComponent(fileId)}?${qs({ alt: 'media', supportsAllDrives: 'true' })}`;
    const res = await this.api(source, url, { headers: { Range: `bytes=${from}-${to}` } });
    if (res.status === 206) {
      const buf = new Uint8Array(await res.arrayBuffer());
      return buf.length > want ? buf.subarray(0, want) : buf;
    }
    // 200: Range를 무시한 응답 — 전체를 내려받지 않고 want 바이트에서 끊는다
    const out = new Uint8Array(want);
    let got = 0;
    const reader = res.body && res.body.getReader ? res.body.getReader() : null;
    if (reader) {
      try {
        while (got < want) {
          const { done, value } = await reader.read();
          if (done) break;
          const take = Math.min(value.length, want - got);
          out.set(value.subarray(0, take), got);
          got += take;
        }
      } finally {
        try { await reader.cancel(); } catch {}
      }
    } else {
      const all = new Uint8Array(await res.arrayBuffer());
      got = Math.min(all.length, want);
      out.set(all.subarray(0, got), 0);
    }
    return out.subarray(0, got);
  }

  /**
   * 앨범 커버 이미지를 Authorization: Bearer 헤더로 직접 받는다.
   * 서비스 워커(_drive 프록시)를 거치지 않으므로 SW 미등록·미제어·토큰 미전달 상태에서도 동작한다.
   * 401이면 api()가 토큰을 갱신해 한 번 더 시도한다.
   */
  async fetchImageBlob(source, fileId) {
    if (!source || !fileId) throw new DriveError('커버 정보를 찾을 수 없어요.', 400);
    const res = await this.api(source, `${API}/files/${encodeURIComponent(fileId)}?${qs({ alt: 'media', supportsAllDrives: 'true' })}`);
    return res.blob();
  }
}

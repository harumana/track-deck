/**
 * TRACK DECK(트랙덱) — 로컬 저장소. (구 DRAMA BOX)
 * 모든 기록(북마크·구간·재생 위치·설정·드라이브 연결)은 이 기기의 localStorage에만 남는다.
 * 서버로 나가는 것은 없다.
 */

// 저장소 키는 이전 이름(DRAMA BOX) 때 쓰던 'dramabox.v1'을 그대로 유지한다 —
// 기존 북마크·재생 기록·드라이브 연결이 새 주소에서도 100% 그대로 남도록.
export const KEY = 'dramabox.v1';
const LEGACY_APP = 'DRAMA BOX';
const APP_NAME = 'TRACK DECK';

export const DEFAULTS = () => ({
  version: 2,
  settings: {
    theme: 'system',      // system | light | dark
    skipSec: 15,          // 10 | 15 | 30 | 60
    artHidden: false,     // 앨범아트 숨김
    viewMode: 'flow',     // flow(커버플로우) | grid(표지벽)
  },
  sources: [],
  works: {},
  positions: {},
  recent: [],
  segments: [],
  customCast: {},       // v2.5: 작품 id → 사용자가 직접 덧붙인 성우 이름 배열
});

const clone = (v) => JSON.parse(JSON.stringify(v));

/* ---------- 값 검사 도우미 (백업 파일·저장소 읽기 공용) ---------- */
const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const asString = (v, max = 300) => (typeof v === 'string' ? v.slice(0, max) : '');
const asNumber = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const DRIVE_ID = /^[A-Za-z0-9_-]{6,300}$/;
const THEMES = ['system', 'light', 'dark'];
const SKIP_SECS = [10, 15, 30, 60];
/** JSON에서 온 객체에 섞여 들어올 수 있는 프로토타입 오염 키 */
const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function cleanSettings(raw) {
  const out = DEFAULTS().settings;
  if (!isPlainObject(raw)) return out;
  if (THEMES.includes(raw.theme)) out.theme = raw.theme;
  const skip = Number(raw.skipSec);
  if (SKIP_SECS.includes(skip)) out.skipSec = skip;
  if (typeof raw.artHidden === 'boolean') out.artHidden = raw.artHidden;
  if (raw.viewMode === 'flow' || raw.viewMode === 'grid') out.viewMode = raw.viewMode;
  return out;
}

function cleanSource(raw) {
  if (!isPlainObject(raw)) return null;
  const id = asString(raw.id, 80);
  const folderId = asString(raw.folderId, 300);
  if (!id || !DRIVE_ID.test(folderId)) return null;
  const kind = raw.kind === 'public' ? 'public' : (raw.kind === 'sample' ? 'sample' : 'oauth');
  return {
    id,
    label: asString(raw.label, 120) || (kind === 'public' ? '공개 폴더' : '내 드라이브'),
    kind,
    folderId,
    // 비밀값은 백업에 담지 않는다(내보내기에서 제외). 예전 백업에 들어 있으면 살리지 않는다.
    apiKey: '',
    email: kind === 'oauth' ? asString(raw.email, 200) : '',
    name: asString(raw.name, 120),
    token: '',
    expiresAt: 0,
    addedAt: asNumber(raw.addedAt, now()),
    lastSync: asNumber(raw.lastSync, 0),
    error: '',
  };
}

function cleanTrack(raw) {
  if (!isPlainObject(raw)) return null;
  const id = asString(raw.id, 300);
  if (!DRIVE_ID.test(id)) return null;
  return {
    id,
    name: asString(raw.name, 300),
    sub: raw.sub == null ? null : (asString(raw.sub, 200) || null),
    size: Math.max(0, asNumber(raw.size, 0)),
    duration: Math.max(0, asNumber(raw.duration, 0)),
  };
}

const cleanThumb = (v) => {
  const s = typeof v === 'string' ? v.slice(0, 600) : '';
  if (!s) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:') return null;
    if (!/(^|\.)(googleusercontent\.com|googleapis\.com)$/i.test(u.hostname)) return null;
    return s;
  } catch { return null; }
};

function cleanWork(raw, key) {
  if (!isPlainObject(raw)) return null;
  const id = asString(raw.id, 300) || asString(key, 300);
  if (!DRIVE_ID.test(id)) return null;
  const tracks = Array.isArray(raw.tracks) ? raw.tracks.map(cleanTrack).filter(Boolean) : [];
  return {
    id,
    sourceId: asString(raw.sourceId, 80),
    name: asString(raw.name, 300),
    folderId: DRIVE_ID.test(asString(raw.folderId, 300)) ? asString(raw.folderId, 300) : id,
    order: asNumber(raw.order, 0),
    coverId: DRIVE_ID.test(asString(raw.coverId, 300)) ? asString(raw.coverId, 300) : null,
    coverThumb: cleanThumb(raw.coverThumb),
    tracks,
    scannedAt: asNumber(raw.scannedAt, 0),
    folderCount: asNumber(raw.folderCount, 0),
  };
}

function cleanPosition(raw) {
  if (!isPlainObject(raw)) return null;
  return {
    t: Math.max(0, asNumber(raw.t, 0)),
    d: Math.max(0, asNumber(raw.d, 0)),
    at: asNumber(raw.at, 0),
  };
}

function cleanRecent(raw) {
  if (!isPlainObject(raw)) return null;
  const workId = asString(raw.workId, 300);
  const trackId = asString(raw.trackId, 300);
  if (!workId || !trackId) return null;
  return { workId, trackId, at: asNumber(raw.at, 0) };
}

function cleanCastNames(raw, max = 20) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const x of raw) {
    const name = asString(x, 40).replace(/\s+/g, ' ').trim();
    if (!name || BLOCKED_KEYS.has(name)) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
    if (out.length >= max) break;
  }
  return out;
}

function cleanCustomCast(raw) {
  const out = {};
  if (!isPlainObject(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (BLOCKED_KEYS.has(key) || !DRIVE_ID.test(String(key))) continue;
    const names = cleanCastNames(value);
    if (names.length) out[key] = names;
  }
  return out;
}

function cleanSegment(raw) {
  if (!isPlainObject(raw)) return null;
  const id = asString(raw.id, 80);
  const trackId = asString(raw.trackId, 300);
  if (!id || !trackId) return null;
  const a = Math.max(0, asNumber(raw.a, 0));
  const b = raw.b == null ? null : Math.max(a, asNumber(raw.b, a));
  return {
    id,
    workId: asString(raw.workId, 300),
    trackId,
    a,
    b,
    quote: asString(raw.quote, 2000),      // 대사 인용 (왼쪽 2.5px 선)
    memo: asString(raw.memo, 2000),        // 내 메모 (굵은 본문)
    isPrivate: raw.isPrivate !== false,    // 이 기기에만 저장 — 나만 보기
    at: asNumber(raw.at, 0),
  };
}

export function uid(prefix = 's') {
  try {
    if (crypto && crypto.randomUUID) return prefix + '_' + crypto.randomUUID().slice(0, 8);
  } catch {}
  return prefix + '_' + Math.random().toString(36).slice(2, 10);
}

export const now = () => Date.now();

export class Store {
  constructor(key = KEY) {
    this.key = key;
    this.data = this._read();
    /** 저장 실패를 화면에 알리는 콜백 — app.js가 연결한다 */
    this.onSaveError = null;
    this._lastSaveErrorAt = 0;
  }

  _read() {
    let raw = null;
    try { raw = localStorage.getItem(this.key); } catch {}
    const base = DEFAULTS();
    if (!raw) return base;
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch { return base; }
    if (!isPlainObject(parsed)) return base;
    const out = base;
    for (const [k, v] of Object.entries(parsed)) {
      if (BLOCKED_KEYS.has(k) || k === 'settings') continue;
      out[k] = v;
    }
    out.settings = cleanSettings(parsed.settings);
    if (!Array.isArray(out.sources)) out.sources = [];
    else out.sources = out.sources.filter((s) => isPlainObject(s) && typeof s.id === 'string');
    if (!isPlainObject(out.works)) out.works = {};
    if (!isPlainObject(out.positions)) out.positions = {};
    if (!Array.isArray(out.recent)) out.recent = [];
    if (!Array.isArray(out.segments)) out.segments = [];
    out.customCast = cleanCustomCast(out.customCast);
    return out;
  }

  /** 저장 — 실패하면 false를 돌려주고, 연결된 onSaveError로 화면에 알린다 */
  save() {
    try {
      localStorage.setItem(this.key, JSON.stringify(this.data));
      return true;
    } catch (e) {
      this._notifySaveError(e);
      return false;
    }
  }

  _notifySaveError(error) {
    const at = now();
    if (at - this._lastSaveErrorAt < 8000) return;   // 토스트가 쏟아지지 않게
    this._lastSaveErrorAt = at;
    const cb = this.onSaveError;
    if (typeof cb !== 'function') return;
    try { cb(error); } catch {}
  }

  get settings() { return this.data.settings; }
  setSetting(key, value) { this.data.settings[key] = value; this.save(); }

  /* ---------- sources ---------- */
  get sources() { return this.data.sources; }
  source(id) { return this.data.sources.find((s) => s.id === id) || null; }
  addSource(src) {
    const item = Object.assign({
      id: uid('src'),
      label: '내 드라이브',
      kind: 'oauth',
      folderId: '',
      apiKey: '',
      email: '',
      name: '',
      token: '',
      expiresAt: 0,
      addedAt: now(),
      lastSync: 0,
    }, src);
    this.data.sources.push(item);
    this.save();
    return item;
  }
  updateSource(id, patch) {
    const s = this.source(id);
    if (!s) return null;
    Object.assign(s, patch);
    this.save();
    return s;
  }
  removeSource(id) {
    this.data.sources = this.data.sources.filter((s) => s.id !== id);
    const gone = new Set(Object.values(this.data.works).filter((w) => w.sourceId === id).map((w) => w.id));
    for (const wid of gone) delete this.data.works[wid];
    this.data.segments = this.data.segments.filter((g) => !gone.has(g.workId));
    this.data.recent = this.data.recent.filter((r) => !gone.has(r.workId));
    this.save();
  }

  /* ---------- works ---------- */
  get works() { return Object.values(this.data.works); }
  work(id) { return this.data.works[id] || null; }
  worksOf(sourceId) { return this.works.filter((w) => w.sourceId === sourceId); }
  upsertWork(work) {
    const prev = this.data.works[work.id];
    this.data.works[work.id] = Object.assign({}, prev, work);
    return this.data.works[work.id];
  }
  updateWork(id, patch) {
    const w = this.data.works[id];
    if (!w) return null;
    Object.assign(w, patch);
    return w;
  }

  /* 지금 소스에 없는 작품 정리 — 기록(북마크)은 지우지 않고 이름만 남긴다 */
  pruneWorks(sourceId, keepIds) {
    let removed = 0;
    for (const w of this.works) {
      if (w.sourceId !== sourceId) continue;
      if (!keepIds.has(w.id)) { delete this.data.works[w.id]; removed += 1; }
    }
    if (removed) this.save();
    return removed;
  }

  /* ---------- positions ---------- */
  position(trackId) { return this.data.positions[trackId] || null; }
  setPosition(trackId, t, d) {
    if (!trackId) return;
    const prev = this.data.positions[trackId] || {};
    this.data.positions[trackId] = {
      t: Math.max(0, Number(t) || 0),
      d: Number(d) || prev.d || 0,
      at: now(),
    };
  }
  clearPosition(trackId) { delete this.data.positions[trackId]; }

  workProgress(work) {
    if (!work || !work.tracks || !work.tracks.length) return 0;
    let sum = 0;
    for (const tr of work.tracks) {
      const p = this.data.positions[tr.id];
      const dur = tr.duration || p?.d || 0;
      if (!p || !dur) continue;
      sum += Math.min(1, p.t / dur);
    }
    return sum / work.tracks.length;
  }

  trackListened(track, duration) {
    const p = this.data.positions[track.id];
    const dur = duration || track.duration || p?.d || 0;
    if (!p || !dur) return 0;
    return Math.min(1, p.t / dur);
  }

  /* ---------- recent ---------- */
  bumpRecent(workId, trackId) {
    const list = this.data.recent.filter((r) => !(r.workId === workId && r.trackId === trackId));
    list.unshift({ workId, trackId, at: now() });
    this.data.recent = list.slice(0, 20);
    this.save();
  }
  clearRecent() { this.data.recent = []; this.save(); }

  /* ---------- segments ---------- */
  segments() { return this.data.segments.slice().sort((a, b) => (b.at || 0) - (a.at || 0)); }
  segmentsForTrack(trackId) {
    return this.segments().filter((g) => g.trackId === trackId).sort((a, b) => a.a - b.a);
  }
  segmentsForWork(workId) {
    return this.segments().filter((g) => g.workId === workId);
  }
  addSegment(seg) {
    const item = Object.assign({ id: uid('seg'), at: now(), quote: '', memo: '', b: null, isPrivate: true }, seg);
    this.data.segments.push(item);
    this.save();
    return item;
  }
  updateSegment(id, patch) {
    const g = this.data.segments.find((x) => x.id === id);
    if (!g) return null;
    Object.assign(g, patch);
    this.save();
    return g;
  }
  removeSegment(id) {
    this.data.segments = this.data.segments.filter((g) => g.id !== id);
    this.save();
  }

  /* ---------- customCast (v2.5) ---------- */
  customCast(workId) {
    const names = this.data.customCast && this.data.customCast[workId];
    return Array.isArray(names) ? names.slice() : [];
  }
  setCustomCast(workId, list) {
    if (!isPlainObject(this.data.customCast)) this.data.customCast = {};
    const names = cleanCastNames(list);
    if (names.length) this.data.customCast[workId] = names;
    else delete this.data.customCast[workId];
    this.save();
    return names;
  }
  addCustomCast(workId, name) {
    const cur = this.customCast(workId);
    cur.push(name);
    return this.setCustomCast(workId, cur);
  }
  removeCustomCast(workId, name) {
    const key = String(name || '').toLowerCase();
    return this.setCustomCast(workId, this.customCast(workId).filter((x) => x.toLowerCase() !== key));
  }

  /* ---------- backup ---------- */
  exportObject() {
    const copy = clone(this.data);
    // 비밀값(토큰·API 키)은 백업 파일에 담지 않는다 — 다시 연결하면 된다
    copy.sources = copy.sources.map(({ token, apiKey, expiresAt, ...rest }) => rest);
    copy.exportedAt = new Date().toISOString();
    copy.app = APP_NAME;
    return copy;
  }

  /** 백업 JSON을 검사해 안전한 값만 \{ settings, sources, works, positions, recent, segments, dropped \}로 만든다 */
  _cleanBackup(obj) {
    if (!isPlainObject(obj)) throw new Error('백업 파일을 읽을 수 없어요.');
    // 이전 이름(DRAMA BOX)으로 만든 백업 파일도 그대로 받아들인다.
    if (obj.app != null && String(obj.app) !== APP_NAME && String(obj.app) !== LEGACY_APP) {
      throw new Error('TRACK DECK 백업 파일이 아니에요.');
    }
    const known = ['settings', 'sources', 'works', 'positions', 'recent', 'segments', 'customCast'];
    if (!known.some((k) => k in obj)) throw new Error('TRACK DECK 백업 파일이 아니에요.');

    // 기본 스키마/타입 검사 — 형식이 어긋난 파일은 일부만 반영하지 않고 거부한다
    const wrong = [
      ['settings', isPlainObject],
      ['sources', Array.isArray],
      ['works', isPlainObject],
      ['positions', isPlainObject],
      ['recent', Array.isArray],
      ['segments', Array.isArray],
    ].filter(([key, ok]) => obj[key] != null && !ok(obj[key])).map(([key]) => key);
    if (wrong.length) {
      throw new Error(`백업 파일 형식이 올바르지 않아요 (${wrong.join(', ')}).`);
    }

    const settings = cleanSettings(obj.settings);
    const rawSources = Array.isArray(obj.sources) ? obj.sources : [];
    const sources = rawSources.map(cleanSource).filter(Boolean);
    const works = {};
    if (isPlainObject(obj.works)) {
      for (const [key, value] of Object.entries(obj.works)) {
        if (BLOCKED_KEYS.has(key)) continue;
        const work = cleanWork(value, key);
        if (work) works[work.id] = work;
      }
    }
    const positions = {};
    if (isPlainObject(obj.positions)) {
      for (const [key, value] of Object.entries(obj.positions)) {
        if (BLOCKED_KEYS.has(key) || !DRIVE_ID.test(String(key))) continue;
        const pos = cleanPosition(value);
        if (pos) positions[key] = pos;
      }
    }
    const recent = (Array.isArray(obj.recent) ? obj.recent : [])
      .map(cleanRecent).filter(Boolean)
      .sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 30);
    const segments = (Array.isArray(obj.segments) ? obj.segments : []).map(cleanSegment).filter(Boolean);
    const customCast = cleanCustomCast(obj.customCast);

    const sent = rawSources.length + (isPlainObject(obj.works) ? Object.keys(obj.works).length : 0) + (Array.isArray(obj.segments) ? obj.segments.length : 0);
    const kept = sources.length + Object.keys(works).length + segments.length;
    if (sent > 0 && kept === 0) throw new Error('백업 내용이 손상되어 불러올 수 없어요.');
    return { settings: settings, sources: sources, works: works, positions: positions, recent: recent, segments: segments, customCast: customCast, dropped: sent - kept };
  }

  importObject(obj, { merge = false } = {}) {
    const incoming = this._cleanBackup(obj);
    if (merge) {
      const have = new Set(this.data.sources.map((s) => s.id));
      for (const s of incoming.sources) {
        if (!have.has(s.id)) this.data.sources.push(Object.assign({}, s));
      }
      Object.assign(this.data.works, incoming.works);
      Object.assign(this.data.positions, incoming.positions);
      const segIds = new Set(this.data.segments.map((g) => g.id));
      for (const g of incoming.segments) if (!segIds.has(g.id)) this.data.segments.push(g);
      const keys = new Set(this.data.recent.map((r) => r.workId + '|' + r.trackId));
      for (const r of incoming.recent) if (!keys.has(r.workId + '|' + r.trackId)) this.data.recent.push(r);
      this.data.recent.sort((a, b) => (b.at || 0) - (a.at || 0));
      if (!isPlainObject(this.data.customCast)) this.data.customCast = {};
      for (const [wid, names] of Object.entries(incoming.customCast)) {
        this.data.customCast[wid] = cleanCastNames([...(this.data.customCast[wid] || []), ...names]);
      }
    } else {
      this.data = Object.assign(DEFAULTS(), {
        version: 2,
        settings: incoming.settings,
        sources: incoming.sources,
        works: incoming.works,
        positions: incoming.positions,
        recent: incoming.recent,
        segments: incoming.segments,
        customCast: incoming.customCast,
      });
    }
    const saved = this.save();
    if (!saved) throw new Error('저장 공간이 부족해 백업을 저장하지 못했어요.');
    return {
      sources: incoming.sources.length,
      works: Object.keys(incoming.works).length,
      segments: incoming.segments.length,
      customCast: Object.keys(incoming.customCast).length,
      dropped: incoming.dropped,
    };
  }

  reset() {
    this.data = DEFAULTS();
    this.save();
  }

  usageBytes() {
    try { return new Blob([localStorage.getItem(this.key) || '']).size; } catch { return 0; }
  }
}

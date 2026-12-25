/**
 * TRACK DECK v2 — 재생 자동 캐시 (playCache, IndexedDB).
 * 한 번 들은 트랙은 여기에 저장해 두고, 다음부터는 드라이브를 다시 타지 않고 바로 재생한다.
 * 저장 공간(QuotaExceededError)이 모자랄 때만 가장 오래된 항목부터 비운다.
 * 재생 기록·북마크처럼 localStorage를 쓰지 않아 용량이 큰 음원을 담아도 된다.
 */

// IndexedDB 이름은 이전 이름(DRAMA BOX) 때 그대로 유지 — 이미 받아 둔 재생 캐시를 버리지 않는다
const DB_NAME = 'drama-box';
// v2.3: coverCache(MP3 내장 APIC 커버) 스토어 추가 — 기존 playCache는 그대로 남는다(버전 1 → 2 업그레이드)
const DB_VER = 2;
const STORE = 'playCache';
const COVER_STORE = 'coverCache';

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    let req;
    try { req = indexedDB.open(DB_NAME, DB_VER); } catch (e) { reject(e); return; }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(COVER_STORE)) db.createObjectStore(COVER_STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB를 열지 못했어요.'));
    req.onblocked = () => reject(new Error('IndexedDB가 사용 중이에요.'));
  }).catch((e) => { dbPromise = null; throw e; });
  return dbPromise;
}

function tx(db, mode, store = STORE) { return db.transaction(store, mode).objectStore(store); }

function wrap(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('캐시 요청 실패'));
  });
}

/** 저장된 재생 캐시 — 크기가 다르면(파일이 바뀌면) 버리고 null */
export async function cacheGet(id, { size } = {}) {
  if (!id) return null;
  try {
    const db = await openDb();
    const rec = await wrap(tx(db, 'readonly').get(id));
    if (!rec || !rec.blob || !rec.blob.size) return null;
    const want = Number(size) || 0;
    if (want > 0 && rec.blob.size !== want) {
      await cacheDel(id);
      return null;
    }
    return rec;
  } catch { return null; }
}

export async function cacheDel(id) {
  try {
    const db = await openDb();
    await wrap(tx(db, 'readwrite').delete(id));
  } catch {}
}

/** 가장 오래 전에 저장한 항목부터 1/3을 비운다 (지금 재생 중인 항목은 보호) */
export async function cacheEvict(protectId = '') {
  let list = [];
  try {
    const db = await openDb();
    list = await wrap(tx(db, 'readonly').getAll());
  } catch { return 0; }
  const rows = (list || []).filter((r) => r && r.id && r.id !== protectId)
    .sort((a, b) => (Number(a.cachedAt) || 0) - (Number(b.cachedAt) || 0));
  if (!rows.length) return 0;
  const take = Math.max(1, Math.ceil(rows.length / 3));
  let n = 0;
  for (const r of rows.slice(0, take)) {
    await cacheDel(r.id);
    n += 1;
  }
  return n;
}

/** 블롭을 캐시에 저장 — 공간이 모자라면 오래된 것부터 비우고 다시 시도 */
export async function cachePut(id, blob, meta = {}) {
  if (!id || !blob || !blob.size) return false;
  const rec = {
    id,
    blob,
    size: blob.size,
    cachedAt: Date.now(),
    workId: meta.workId || '',
    trackName: meta.trackName || '',
  };
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      const db = await openDb();
      await wrap(tx(db, 'readwrite').put(rec));
      return true;
    } catch (e) {
      const quota = e && (e.name === 'QuotaExceededError' || /quota/i.test(String(e.message || '')));
      if (!quota) return false;
      const evicted = await cacheEvict(id);
      if (!evicted) return false;
    }
  }
  return false;
}

export async function cacheStats() {
  try {
    const db = await openDb();
    const list = await wrap(tx(db, 'readonly').getAll());
    let bytes = 0;
    for (const r of list || []) bytes += Number(r?.size) || r?.blob?.size || 0;
    return { count: (list || []).length, bytes };
  } catch { return { count: 0, bytes: 0 }; }
}

export async function cacheClear() {
  try {
    const db = await openDb();
    await wrap(tx(db, 'readwrite').clear());
    return true;
  } catch { return false; }
}

/* ---------- v2.3: MP3 내장 커버 캐시 (coverCache) ----------
   레코드: { id: workId, sourceId, trackId, status: 'ok' | 'none', mime, blob, size, cachedAt }
   · status 'ok'  → blob(이미지) 영구 캐시 (다음 방문엔 네트워크 0회)
   · status 'none' → 첫 트랙에 APIC가 없다는 결과도 캐시해 매번 재요청하지 않는다
   · trackId가 바뀌면(작품을 새로 읽어 첫 트랙이 달라지면) 오래된 레코드로 보고 무시한다 */

export async function coverGet(id) {
  if (!id) return null;
  try {
    const db = await openDb();
    const rec = await wrap(tx(db, 'readonly', COVER_STORE).get(id));
    return rec || null;
  } catch { return null; }
}

export async function coverPut(rec) {
  if (!rec || !rec.id) return false;
  try {
    const db = await openDb();
    const row = {
      id: rec.id,
      sourceId: rec.sourceId || '',
      trackId: rec.trackId || '',
      status: rec.status === 'ok' ? 'ok' : 'none',
      mime: rec.mime || '',
      blob: rec.status === 'ok' ? (rec.blob || null) : null,
      size: rec.status === 'ok' && rec.blob ? rec.blob.size : 0,
      cachedAt: rec.cachedAt || Date.now(),
    };
    await wrap(tx(db, 'readwrite', COVER_STORE).put(row));
    return true;
  } catch { return false; }
}

export async function coverDel(id) {
  try {
    const db = await openDb();
    await wrap(tx(db, 'readwrite', COVER_STORE).delete(id));
  } catch {}
}

export async function coverClear() {
  try {
    const db = await openDb();
    await wrap(tx(db, 'readwrite', COVER_STORE).clear());
    return true;
  } catch { return false; }
}

export async function coverStats() {
  try {
    const db = await openDb();
    const list = await wrap(tx(db, 'readonly', COVER_STORE).getAll());
    let bytes = 0;
    for (const r of list || []) bytes += Number(r?.size) || r?.blob?.size || 0;
    return { count: (list || []).length, bytes };
  } catch { return { count: 0, bytes: 0 }; }
}

/** 드라이브 주소에서 파일 전체를 받아 캐시에 넣는다 (백그라운드용) */
export async function cacheFromUrl(id, url, { signal, size, meta } = {}) {
  if (!id || !url) return false;
  try {
    const res = await fetch(url, { signal, cache: 'no-store' });
    if (!res.ok) return false;
    const blob = await res.blob();
    if (!blob.size) return false;
    const want = Number(size) || 0;
    if (want > 0 && blob.size !== want) return false;
    return await cachePut(id, blob, meta);
  } catch { return false; }
}

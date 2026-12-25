/**
 * TRACK DECK v2.5 — 앱 화면. (구 DRAMA BOX)
 * 보관함(커버플로우·표지벽) · 성우별 보기 · 북마크 · 재생목록 · 설정 다섯 탭
 * + 바텀시트 플레이어 · 작품 상세 페이지 시트 · cmdk 스타일 빠른 검색 · Sonner 스타일 토스트.
 * v2.3: 별도 표지 파일이 없는 작품은 첫 MP3 트랙의 ID3v2 APIC 앨범 아트를 자동 추출한다.
 * v2.5: data/cast.json 의 공식 성우진·제작사를 파일 태그 수정 없이 작품에 붙여 '성우별 보기' 탭을 연다.
 */

import { Store } from './store.js';
import {
  DriveHub, NeedsAuth, DriveError, BASE,
  isFolder, resolveFolderId, extractFolderId, DEFAULT_CLIENT_ID, hiResThumb,
} from './drive.js';
import { Player } from './player.js';
import * as Cache from './cache.js';
import { ID3_RANGE_BYTES, ID3_MAX_TAG_BYTES, parseId3Header, parseId3Cover } from './id3.js';
import {
  SAMPLE_SOURCE, SAMPLE_WORKS, SAMPLE_SEGMENTS, SAMPLE_POSITIONS, SAMPLE_RECENT, sampleAudioUrl,
} from './sample.js';
import * as U from './ui.js';

const {
  $, $$, esc, icon, fmtTime, fmtStamp, fmtClock, fmtBytes, timeAgo, nat, prettyName, initialOf,
  gradientFor, toast, openSheet, closeSheet, confirmSheet, promptSheet, setBusy, download, pickFile,
  safeUrl, safeImgUrl,
} = U;

const APP_VERSION = '2.5.0';
const SAMPLE_KEY = 'dramabox.v1.sample';   // 이전 이름(DRAMA BOX) 때의 키 그대로 — 샘플 모드 기록도 유지
const SPEEDS = [0.75, 0.8, 0.9, 1.0, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2.0];
const TABS = ['library', 'cast', 'bookmarks', 'queue', 'settings'];
const TITLES = { library: '보관함', cast: '성우별 보기', bookmarks: '북마크', queue: '재생목록', settings: '설정' };

const realStore = new Store();
const drive = new DriveHub(realStore);

let sampleStore = null;
let sampleMode = false;
let store = realStore;          // 지금 화면이 읽는 저장소 (샘플 미리보기 중이면 sampleStore)

let player = null;
let view = 'library';
let workOpen = null;
let filterSource = 'all';
let flowItems = [];
let flowIndex = 0;
let flowDrag = null;
let flowClickSuppressUntil = 0;   // 스와이프 직후 따라오는 click 한 번을 먹지 않게
const bmOpen = new Set();
let bmSeeded = false;
const scanning = new Set();
const workPromises = new Map();
let seeking = false;
let closingUI = false;
let lastPaint = 0;
let saveTimer = 0;

/* 빠른 검색 상태 */
let cmdOpen = false;
let cmdQuery = '';
let cmdSel = 0;
let cmdItems = [];

/* v2.5 성우별 보기 상태 */
let castLoaded = false;            // data/cast.json 을 읽었는지
let castLoadFailed = false;
let castQuery = '';                // 성우 검색어
let castSel = '';                  // 지금 열어 본 성우 이름 (빈 문자열이면 성우 목록)
let castByName = new Map();        // 정규화한 작품 이름 → { cast, maker, author, note }
let castActorNames = new Map();    // 정규화한 성우 이름 → 화면에 보일 이름

/* =========================================================
   작은 도우미
   ========================================================= */
const saveErrorToast = () => toast('기록을 저장하지 못했어요. 저장 공간을 확인해 주세요.', { error: true, ms: 4000 });

function gradient(work) {
  if (work && Array.isArray(work.grad) && work.grad.length === 2) return work.grad;
  return gradientFor(work?.name || '');
}

function settings() { return realStore.settings; }
function settingsSkip() { return Number(settings().skipSec) || 15; }

function setSetting(key, value) {
  realStore.setSetting(key, value);
}

function applyTheme() {
  const theme = settings().theme || 'system';
  const dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.themePref = theme;
  const meta = $('#themeColor');
  if (meta) meta.setAttribute('content', dark ? '#08090d' : '#f4f5f8');
}
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => { applyTheme(); });

function applyArt() {
  const hidden = !!settings().artHidden;
  document.documentElement.classList.toggle('no-art', hidden);
  document.body.classList.toggle('no-art', hidden);
}

function saveSoon() {
  clearTimeout(saveTimer);
  const target = store;
  saveTimer = setTimeout(() => { try { target.save(); } catch {} }, 800);
}
window.addEventListener('pagehide', () => { try { store.save(); realStore.save(); } catch {} });

async function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  try {
    // updateViaCache:'none' — iOS Safari가 캐시한 sw.js를 쓰지 않고 항상 새로 받게 한다
    const reg = await navigator.serviceWorker.register(BASE + 'sw.js', { scope: BASE, updateViaCache: 'none' });
    drive.swReady();
    reg?.update?.().catch(() => {});
  } catch (e) { console.warn('sw', e); }
}

/* =========================================================
   샘플 미리보기 저장소
   ========================================================= */
function loadSampleStore() {
  if (sampleStore) return sampleStore;
  const s = new Store(SAMPLE_KEY);
  s.onSaveError = saveErrorToast;
  if (!s.sources.length || !s.works.length) {
    s.reset();
    s.data.sources = [Object.assign({}, SAMPLE_SOURCE)];
    const now = Date.now();
    for (const w of SAMPLE_WORKS) {
      s.data.works[w.id] = {
        id: w.id, sourceId: SAMPLE_SOURCE.id, name: w.name, folderId: w.id, order: w.order,
        coverId: null, grad: w.grad.slice(), tracks: w.tracks.map((t) => Object.assign({}, t)),
        scannedAt: now - 1000 * 60 * 60 * 24 * 3, folderCount: 0,
      };
    }
    s.data.positions = JSON.parse(JSON.stringify(SAMPLE_POSITIONS));
    s.data.recent = JSON.parse(JSON.stringify(SAMPLE_RECENT));
    s.data.segments = SAMPLE_SEGMENTS.map((g) => Object.assign({}, g));
    s.save();
  }
  sampleStore = s;
  return s;
}

function enableSample() {
  loadSampleStore();
  if (player) player.clearQueue();
  store = sampleStore;
  sampleMode = true;
  flowIndex = 0; bmSeeded = false; bmOpen.clear(); filterSource = 'all';
  if (view !== 'library') setView('library'); else renderView({ refresh: true });
  toast('샘플 미리보기를 켰어요. 실제 작품은 드라이브를 연결하면 보여요.');
}

function disableSample() {
  if (player) player.clearQueue();
  sampleMode = false;
  store = realStore;
  flowIndex = 0; bmSeeded = false; bmOpen.clear(); filterSource = 'all';
  if (view !== 'library') setView('library'); else renderView({ refresh: true });
  updateMini();
  toast('샘플 미리보기를 껐어요');
}

/* =========================================================
   부팅
   ========================================================= */
function boot() {
  realStore.onSaveError = saveErrorToast;
  drive.onTokenChanged = () => {
    // 토큰이 갱신·재연결되면 실패했던 커버를 다시 불러오고 화면을 새로 그린다
    clearCoverFailures();
    scheduleRefresh();
  };
  applyTheme();
  applyArt();
  setupPlayer();
  bindGlobal();
  renderView();
  registerSW();
  drive.restoreTokens().then(() => { if (realStore.sources.length) scheduleRefresh(); });
  setTimeout(autoSync, 500);
  handleQuery();
  loadCastData();
}

function autoSync() {
  const SIX_H = 6 * 3600 * 1000;
  for (const source of realStore.sources) {
    if (source.kind === 'sample') continue;
    const works = realStore.worksOf(source.id);
    if (!works.length || Date.now() - (source.lastSync || 0) > SIX_H) {
      scanSource(source).catch(() => {});
    } else {
      scanWorksInBackground(works).catch(() => {});
    }
  }
}

/* =========================================================
   라우팅 · 상단바
   ========================================================= */
function setView(next) {
  if (!TABS.includes(next)) next = 'library';
  if (workOpen) closeWorkScreen(false, { instant: true });
  view = next;
  $$('.view').forEach((el) => { el.hidden = el.dataset.view !== next; });
  $$('.tab').forEach((b) => {
    const on = b.dataset.tab === next;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  });
  window.scrollTo(0, 0);
  renderView();
}

function renderView({ refresh = false } = {}) {
  const top = window.scrollY;
  renderTopbar();
  if (view === 'library') renderLibrary();
  else if (view === 'cast') renderCast();
  else if (view === 'bookmarks') renderBookmarks();
  else if (view === 'queue') renderQueue();
  else if (view === 'settings') renderSettings();
  if (refresh) window.scrollTo(0, top);
  updateMini();
}

let refreshTimer = 0;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    renderView({ refresh: true });
    if (workOpen) renderWorkPage(true);
  }, 380);
}

function renderTopbar() {
  const el = $('#topbar');
  let actions = '';
  if (view === 'library') {
    const mode = settings().viewMode === 'grid' ? 'grid' : 'flow';
    actions = `
      <button class="glass-btn" type="button" data-act="search" aria-label="빠른 검색">${icon('search')}</button>
      <div class="seg-toggle" role="group" aria-label="보관함 보기 방식">
        <button type="button" data-act="viewmode" data-mode="flow" class="${mode === 'flow' ? 'on' : ''}" aria-label="커버플로우 보기" aria-pressed="${mode === 'flow'}">${icon('flow')}</button>
        <button type="button" data-act="viewmode" data-mode="grid" class="${mode === 'grid' ? 'on' : ''}" aria-label="표지벽 보기" aria-pressed="${mode === 'grid'}">${icon('grid')}</button>
      </div>`;
  } else if (view !== 'settings') {
    actions = `<button class="glass-btn" type="button" data-act="search" aria-label="빠른 검색">${icon('search')}</button>`;
  }

  const nWorks = store.works.length;
  let sub = '';
  if (view === 'library') {
    if (sampleMode) sub = `샘플 작품 ${nWorks}개 · 미리보기`;
    else if (scanning.size && !nWorks) sub = '드라이브에서 작품을 읽는 중…';
    else if (realStore.sources.length) sub = `작품 ${nWorks} · 드라이브 ${realStore.sources.length}${scanning.size ? ' · 읽는 중…' : ''}`;
    else sub = '트랙덱 — 오디오 드라마 보관함';
  } else if (view === 'cast') {
    if (sampleMode) sub = '샘플 미리보기에는 성우 정보가 없어요';
    else {
      const all = buildCastAggregate();
      const matched = new Set(all.flatMap((g) => g.works.map((w) => w.id))).size;
      sub = all.length ? `성우 ${all.length}명 · 작품 ${matched}개` : '작품 상세에서 + 성우로 태그를 붙여 보세요';
    }
  } else if (view === 'bookmarks') {
    const segs = store.segments();
    const w = new Set(segs.map((g) => g.workId)).size;
    sub = segs.length ? `구간 ${segs.length}개 · 작품 ${w}개` : '좋아하는 대사와 구간을 모아 둬요';
  } else if (view === 'queue') {
    const cur = player?.current;
    if (cur) sub = `${cur.work.name} · 재생목록 ${player.queue.length}개`;
    else if (player && player.queue.length) sub = `대기열 ${player.queue.length}개 · 재생 전`;
    else sub = '대기열이 비어 있어요';
  } else {
    sub = `TRACK DECK ${APP_VERSION}`;
  }

  el.innerHTML = `
    <div class="topbar-row">
      <span class="brand"><img class="brand-mark" src="icons/icon-192.png?v=2.5.0" alt="" width="24" height="24" decoding="async" />TRACK DECK</span>
      <div class="topbar-actions">${actions}</div>
    </div>
    <h1 class="big-title">${TITLES[view]}</h1>
    <p class="top-sub">${esc(sub)}</p>`;
}

/* =========================================================
   보관함
   ========================================================= */
function activeWorks() {
  return store.works.slice().sort((a, b) => (a.order || 0) - (b.order || 0) || nat(a.name, b.name));
}

function filteredWorks() {
  let list = activeWorks();
  if (filterSource !== 'all') list = list.filter((w) => w.sourceId === filterSource);
  return list;
}

function recentItems() {
  const out = [];
  for (const r of store.data.recent) {
    const work = store.work(r.workId);
    if (!work) continue;
    const track = (work.tracks || []).find((t) => t.id === r.trackId) || { id: r.trackId, name: '트랙' };
    out.push({ work, track });
    if (out.length >= 10) break;
  }
  return out;
}

function recentWorks(n = 6) {
  const out = [];
  for (const r of recentItems()) {
    if (!out.some((w) => w.id === r.work.id)) out.push(r.work);
    if (out.length >= n) break;
  }
  return out;
}

function carouselItems() {
  const all = filteredWorks();
  const map = new Map(all.map((w) => [w.id, w]));
  const out = [];
  for (const r of store.data.recent) {
    const w = map.get(r.workId);
    if (w && !out.some((x) => x.id === w.id)) out.push(w);
    if (out.length >= 8) break;
  }
  for (const w of all) if (!out.some((x) => x.id === w.id)) out.push(w);
  return out;
}

/* =========================================================
   앨범 커버 — OAuth 드라이브도 SW 없이 그린다
   ---------------------------------------------------------
   · 공개 폴더: API 키가 붙은 alt=media 주소를 <img src>로 바로 쓴다.
   · OAuth: ① 고해상도 썸네일(coverThumb)을 먼저 시도 → 실패하면
            ② Authorization: Bearer로 alt=media 원본을 fetch 해 blob URL로 그린다.
            (googleapis는 CORS를 허용하므로 서비스 워커·토큰 전달에 기대지 않는다)
   · 별도 이미지 파일(coverId)이 없으면(v2.3) 첫 트랙 MP3의 ID3v2 APIC 앨범 아트를
     Range 요청(128KB → 필요 시 태그 끝까지만, 최대 4MB)으로 꺼내 IndexedDB coverCache에 영구 캐시한다.
   · 실패는 메모리에 기억해 두고 <img>를 지우지 않은 채 .cover-broken으로 내린다.
     토큰이 갱신·재연결되면(clearCoverFailures) 다시 불러온다.
   ========================================================= */
const coverBlobs = new Map();       // `${sourceId}:${coverId}` → blob URL
const coverPending = new Map();     // key → Promise<string|null>
const coverFailed = new Set();      // key — 실패 기억
const coverThumbFailed = new Set(); // 실패한 썸네일 주소
let coverScrollBound = false;

/* v2.3 — MP3 내장 APIC 커버 (작품 id 기준) */
const apicUrls = new Map();         // workId → blob URL
const apicPending = new Map();      // workId → Promise<string|null>
const apicNone = new Set();         // workId — APIC 없음 (IndexedDB에 none 캐시)
const apicFailed = new Set();       // workId — 일시적 실패 (토큰 갱신·재읽기 때 다시 시도)
const COVER_MAX_CONCURRENT = 3;     // 커버 네트워크 요청 동시 실행 수
let coverRunning = 0;
const coverTasks = [];

/** 커버 요청(별도 이미지·APIC)을 최대 3개까지만 동시에 실행한다 */
function withCoverSlot(task) {
  return new Promise((resolve, reject) => {
    const run = () => {
      coverRunning += 1;
      Promise.resolve().then(task).then(resolve, reject).finally(() => {
        coverRunning -= 1;
        const next = coverTasks.shift();
        if (next) next();
      });
    };
    if (coverRunning < COVER_MAX_CONCURRENT) run(); else coverTasks.push(run);
  });
}

function coverKey(work) {
  return work && work.coverId ? `${work.sourceId}:${work.coverId}` : '';
}

/** 별도 표지 파일 없이도 첫 트랙에서 ID3v2 APIC 커버를 꺼낼 수 있는 작품인가 */
function apicEligible(work) {
  if (!work || work.coverId) return false;
  const source = store.source(work.sourceId);
  if (!source || (source.kind !== 'oauth' && source.kind !== 'public')) return false;
  return !!(work.tracks && work.tracks.length && work.tracks[0] && work.tracks[0].id);
}

function coverSrc(work) {
  if (!work) return '';
  const source = store.source(work.sourceId);
  if (!source || source.kind === 'sample') return '';
  if (!work.coverId) return apicUrls.get(work.id) || '';
  if (source.kind === 'oauth') {
    const blob = coverBlobs.get(coverKey(work));
    if (blob) return blob;
    return (work.coverThumb && !coverThumbFailed.has(work.coverThumb) && safeImgUrl(work.coverThumb)) || '';
  }
  try { return safeImgUrl(drive.imageUrl(source, work.coverId)); } catch { return ''; }
}

function coverImgHTML(work, { lazy = true } = {}) {
  if (!work || settings().artHidden) return '';
  const source = store.source(work.sourceId);
  if (!source || source.kind === 'sample') return '';
  if (!work.coverId) {
    // 1순위인 별도 표지 파일이 없다 → MP3 내장 APIC 커버
    if (!apicEligible(work)) return '';
    const id = work.id;
    if (apicNone.has(id) || apicFailed.has(id)) return '';
    const url = apicUrls.get(id);
    if (url) return `<img src="${esc(url)}" alt="" decoding="async" data-cover="apic" data-apic-work="${esc(id)}" />`;
    return `<img alt="" decoding="async" data-cover="apic" data-apic-work="${esc(id)}" data-cover-key="apic:${esc(id)}" />`;
  }
  if (source.kind === 'public') {
    const src = coverSrc(work);
    return src ? `<img src="${esc(src)}" alt=""${lazy ? ' loading="lazy"' : ''} decoding="async" data-cover="public" />` : '';
  }
  const key = coverKey(work);
  if (!key) return '';
  if (coverFailed.has(key)) {
    // 실패를 기억해 둔 상태 — <img>는 지우지 않고 숨겨 둔다(토큰 갱신·재연결 때 다시 불러온다)
    return `<img alt="" hidden data-cover="oauth" data-cover-failed="1" data-cover-key="${esc(key)}" data-cover-id="${esc(work.coverId)}" data-cover-source="${esc(work.sourceId)}" />`;
  }
  const cached = coverBlobs.get(key);
  if (cached) return `<img src="${esc(cached)}" alt="" decoding="async" data-cover="blob" data-cover-key="${esc(key)}" />`;
  const thumb = work.coverThumb && !coverThumbFailed.has(work.coverThumb) ? safeImgUrl(work.coverThumb) : '';
  const base = `data-cover="oauth" data-cover-key="${esc(key)}" data-cover-id="${esc(work.coverId)}" data-cover-source="${esc(work.sourceId)}"`;
  if (thumb) return `<img src="${esc(thumb)}" alt="" decoding="async" ${base} data-cover-thumb="${esc(thumb)}" />`;
  return `<img alt="" decoding="async" ${base} />`;
}

function coverHTML(work, extra = '') {
  const [c1, c2] = gradient(work);
  const name = work?.name || '';
  // 실패를 기억해 둔 커버도 .cover-broken으로 남겨 재시도 가능한 상태임을 표시한다
  const broken = work?.coverId && coverFailed.has(coverKey(work)) ? ' cover-broken' : '';
  return `<span class="cover ${extra}${broken}" style="--c1:${c1};--c2:${c2}"><span class="initial">${esc(initialOf(name))}</span><span class="cover-name"><small>TRACK DECK</small><b>${esc(name)}</b></span>${coverImgHTML(work)}</span>`;
}

function wireImgFallbacks(root) {
  $$('img', root).forEach((img) => {
    if (img.dataset.wired) return;
    img.dataset.wired = '1';
    img.addEventListener('error', () => onCoverError(img));
    const kind = img.dataset.cover;
    if ((kind === 'oauth' || kind === 'apic') && !img.getAttribute('src') && img.dataset.coverFailed !== '1') queueCoverLoad(img);
  });
}

function isCoverNearViewport(img) {
  if (!img.isConnected) return false;
  // 커버플로우에서 화면에 보이는 카드(가운데·양옆)만 먼저 불러온다
  const flowCard = img.closest('.flow-card');
  if (flowCard && !flowCard.classList.contains('on') && !flowCard.classList.contains('near')) return false;
  let r = img.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) {
    // src가 없는 placeholder <img>는 CSS(.cover img:not([src]){display:none})로 상자가 없다
    // → 감싸는 표지 상자의 위치로 화면 근접을 판단한다
    const box = img.closest('.cover, .art, .mini-art');
    if (box && box.getClientRects().length) r = box.getBoundingClientRect();
    else return true;   // 숨겨진 화면(플레이어·다른 탭)은 필요할 때 쓰이므로 바로 받는다
    if (r.width === 0 && r.height === 0) return true;
  }
  const vh = window.innerHeight || document.documentElement.clientHeight || 800;
  return r.bottom > -500 && r.top < vh + 500;
}

function bindCoverScroll() {
  if (coverScrollBound) return;
  coverScrollBound = true;
  let raf = 0;
  window.addEventListener('scroll', () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      $$('img[data-cover-waiting="1"]').forEach((img) => {
        if (!img.isConnected || !isCoverNearViewport(img)) return;
        delete img.dataset.coverWaiting;
        img.dataset.coverLoading = '1';
        loadCoverForImg(img);
      });
    });
  }, { passive: true });
}

function queueCoverLoad(img) {
  if (!img || img.dataset.coverLoading === '1' || img.dataset.coverWaiting === '1') return;
  if (isCoverNearViewport(img)) { img.dataset.coverLoading = '1'; loadCoverForImg(img); }
  else { img.dataset.coverWaiting = '1'; bindCoverScroll(); }
}

/** 커버플로우를 넘겨 가운데·양옆이 바뀌면 그 카드의 커버를 바로 불러온다 */
function queueNearFlowCovers() {
  $$('.flow-card.on img[data-cover], .flow-card.near img[data-cover]').forEach((img) => {
    const kind = img.dataset.cover;
    if (kind !== 'oauth' && kind !== 'apic') return;
    if (img.getAttribute('src') || img.dataset.coverLoading === '1' || img.dataset.coverFailed === '1') return;
    delete img.dataset.coverWaiting;
    img.dataset.coverLoading = '1';
    loadCoverForImg(img);
  });
}

function markCoverBroken(img) {
  const box = img.closest('.cover, .art, .mini-art');
  if (box) box.classList.add('cover-broken');
  img.removeAttribute('src');
  img.hidden = true;
}

function onCoverError(img) {
  if (img.dataset.coverThumb) {
    // ① 썸네일 실패 → ② Bearer 원본으로 폴백 (같은 <img>에 blob URL을 붙인다)
    coverThumbFailed.add(img.dataset.coverThumb);
    delete img.dataset.coverThumb;
    img.removeAttribute('src');
    if (!coverFailed.has(img.dataset.coverKey || '')) {
      img.dataset.coverLoading = '1';
      loadCoverForImg(img);
      return;
    }
  }
  if (img.dataset.cover === 'blob' || img.dataset.cover === 'oauth') {
    const key = img.dataset.coverKey || '';
    const blob = coverBlobs.get(key);
    if (blob) { try { URL.revokeObjectURL(blob); } catch {} coverBlobs.delete(key); }
    if (key) coverFailed.add(key);
  }
  markCoverBroken(img);
}

function fetchCoverBlob(sourceId, fileId, key) {
  if (coverBlobs.has(key)) return Promise.resolve(coverBlobs.get(key));
  if (coverPending.has(key)) return coverPending.get(key);
  const source = realStore.source(sourceId);
  if (!source) return Promise.resolve(null);
  const p = withCoverSlot(async () => {
    try {
      const blob = await drive.fetchImageBlob(source, fileId);
      if (!blob || !blob.size) throw new Error('empty cover');
      const url = URL.createObjectURL(blob);
      coverBlobs.set(key, url);
      coverFailed.delete(key);
      return url;
    } catch (e) {
      coverFailed.add(key);
      if (e instanceof NeedsAuth) console.warn('cover needs auth', sourceId);
      return null;
    } finally {
      coverPending.delete(key);
    }
  });
  coverPending.set(key, p);
  return p;
}

/* ---------- v2.3: MP3 내장 ID3v2 APIC 커버 ---------- */

/** 작품 하나의 APIC 커버 URL을 확보한다 — 메모리 → IndexedDB coverCache → Range 요청 순서 */
function ensureApicCover(work) {
  const id = work?.id;
  if (!id || !apicEligible(work)) return Promise.resolve(null);
  if (apicUrls.has(id)) return Promise.resolve(apicUrls.get(id));
  if (apicNone.has(id) || apicFailed.has(id)) return Promise.resolve(null);
  if (apicPending.has(id)) return apicPending.get(id);
  const track = work.tracks[0];
  const source = realStore.source(work.sourceId);
  const p = withCoverSlot(async () => {
    try {
      // ① IndexedDB 영구 캐시 (다음 방문엔 네트워크 0회)
      const cached = await Cache.coverGet(id);
      if (cached && cached.trackId === track.id) {
        if (cached.status === 'ok' && cached.blob && cached.blob.size) {
          const url = URL.createObjectURL(cached.blob);
          apicUrls.set(id, url);
          return url;
        }
        if (cached.status === 'none') { apicNone.add(id); return null; }
      }
      if (!source) { apicFailed.add(id); return null; }
      // ② 첫 트랙에서 ID3v2 APIC 추출 (Range 요청만)
      const result = await extractApicCover(source, track);
      if (!result) {
        apicNone.add(id);
        await Cache.coverPut({ id, sourceId: work.sourceId, trackId: track.id, status: 'none', cachedAt: Date.now() });
        return null;
      }
      const blob = new Blob([result.data], { type: result.mime });
      await Cache.coverPut({ id, sourceId: work.sourceId, trackId: track.id, status: 'ok', mime: result.mime, blob, cachedAt: Date.now() });
      const url = URL.createObjectURL(blob);
      apicUrls.set(id, url);
      apicFailed.delete(id);
      return url;
    } catch (e) {
      apicFailed.add(id);
      if (e instanceof NeedsAuth) console.warn('apic cover needs auth', work.sourceId);
      return null;
    } finally {
      apicPending.delete(id);
    }
  });
  apicPending.set(id, p);
  return p;
}

/**
 * 첫 트랙에서 ID3v2 APIC 이미지를 꺼낸다.
 *   1) Range: bytes=0-131071 → ID3v2 헤더의 tagSize 확인
 *   2) 태그가 128KB보다 크면 태그 끝(최대 4MB)까지만 추가 Range 요청
 *   (파일 전체 50~150MB는 절대 받지 않는다)
 */
async function extractApicCover(source, track) {
  const first = await drive.fetchMediaRange(source, track.id, 0, ID3_RANGE_BYTES - 1);
  const head = parseId3Header(first);
  if (!head) return null;
  let bytes = first;
  if (first.length < head.needed) {
    const limit = Math.min(head.needed, ID3_MAX_TAG_BYTES);
    if (limit > first.length) bytes = await drive.fetchMediaRange(source, track.id, 0, limit - 1);
  }
  const parsed = parseId3Cover(bytes);
  return parsed.cover ? { mime: parsed.cover.mime, data: parsed.cover.data } : null;
}

/** APIC 커버가 준비되면 같은 작품의 모든 자리(보관함·플레이어·미니)에 바로 반영 */
function applyApicCover(workId, url) {
  $$('img[data-cover="apic"]').forEach((img) => {
    if (img.dataset.apicWork !== workId) return;
    img.hidden = false;
    img.src = url;
    delete img.dataset.coverLoading;
    delete img.dataset.coverWaiting;
    delete img.dataset.coverFailed;
    const box = img.closest('.cover, .art, .mini-art');
    if (box) box.classList.remove('cover-broken');
  });
  const cur = player?.current?.work;
  if (cur && cur.id === workId) {
    updatePlayerUI();
    updateMini();
    updateMediaSession();
  }
}

function loadCoverForImg(img) {
  const kind = img.dataset.cover;
  if (kind === 'apic') {
    const workId = img.dataset.apicWork;
    const work = realStore.work(workId);
    if (!work) { markCoverBroken(img); return; }
    ensureApicCover(work).then((url) => {
      if (!url) {
        if (img.isConnected) { img.hidden = true; delete img.dataset.coverLoading; img.dataset.coverFailed = '1'; }
        return;
      }
      applyApicCover(workId, url);
    });
    return;
  }
  const key = img.dataset.coverKey;
  const sourceId = img.dataset.coverSource;
  const fileId = img.dataset.coverId;
  if (!key || !sourceId || !fileId) { markCoverBroken(img); return; }
  fetchCoverBlob(sourceId, fileId, key).then((url) => {
    if (!url) { if (img.isConnected) markCoverBroken(img); return; }
    if (!img.isConnected) return;
    const box = img.closest('.cover, .art, .mini-art');
    if (box) box.classList.remove('cover-broken');
    img.hidden = false;
    img.dataset.cover = 'blob';
    img.src = url;
    // 같은 작품의 다른 표지(플레이어 아트·미니 플레이어)도 같이 바꾼다
    if (player?.current?.work && coverKey(player.current.work) === key) {
      updatePlayerUI();
      updateMini();
    }
  });
}

function clearCoverFailures(sourceId = '') {
  if (!sourceId) { coverFailed.clear(); coverThumbFailed.clear(); apicFailed.clear(); return; }
  for (const k of [...coverFailed]) if (k.startsWith(sourceId + ':')) coverFailed.delete(k);
  for (const k of [...coverPending]) if (k.startsWith(sourceId + ':')) coverPending.delete(k);
  for (const id of [...apicFailed]) {
    const w = realStore.work(id);
    if (!w || w.sourceId === sourceId) apicFailed.delete(id);
  }
  coverThumbFailed.clear();
}

function dropCoverCache(sourceId = '') {
  for (const [k, url] of [...coverBlobs]) {
    if (sourceId && !k.startsWith(sourceId + ':')) continue;
    try { URL.revokeObjectURL(url); } catch {}
    coverBlobs.delete(k);
  }
  for (const [id, url] of [...apicUrls]) {
    const w = realStore.work(id);
    if (sourceId && (!w || w.sourceId !== sourceId)) continue;
    try { URL.revokeObjectURL(url); } catch {}
    apicUrls.delete(id);
  }
  for (const id of [...apicNone]) {
    const w = realStore.work(id);
    if (!sourceId || !w || w.sourceId === sourceId) apicNone.delete(id);
  }
  clearCoverFailures(sourceId);
}

function workMeta(work) {
  const n = (work.tracks || []).length;
  const total = (work.tracks || []).reduce((a, t) => a + (t.duration || 0), 0);
  const pct = Math.round(store.workProgress(work) * 100);
  const bits = [];
  bits.push(n ? `트랙 ${n}` : '트랙 확인 중');
  if (total) bits.push(fmtTime(total));
  if (pct) bits.push(`${pct}% 들음`);
  return bits.join(' · ');
}

function findResume(work) {
  if (!work) return null;
  const tracks = work.tracks || [];
  for (let i = 0; i < tracks.length; i += 1) {
    const t = tracks[i];
    const p = store.position(t.id);
    const d = t.duration || p?.d || 0;
    if (p && d && p.t > 8 && p.t < d - 8) return { index: i, track: t, t: p.t };
  }
  return null;
}

function onboardHTML() {
  return `<section class="onboard">
    <img class="onboard-art" src="icons/icon-192.png?v=2.5.0" alt="" width="96" height="96" decoding="async" />
    <h2>TRACK DECK · 오디오 드라마 보관함</h2>
    <p>구글 드라이브에 모아 둔 오디오 드라마를 이어 듣고, 좋아하는 대사를 구간으로 저장해 반복해요.</p>
    <div class="onboard-acts">
      <button class="btn primary" type="button" data-act="connect-jjoo">${icon('drive')}01. 드씨 연결</button>
      <button class="btn glass" type="button" data-act="sample-on">${icon('sparkle')}샘플로 체험하기</button>
      <button class="onboard-more" type="button" data-act="add-oauth">다른 폴더 · 공개 폴더 연결</button>
    </div>
    <div class="onboard-feats">
      <div>${icon('repeat-one')}<span>구간 즐겨찾기<br>A-B 반복</span></div>
      <div>${icon('drive')}<span>여러 드라이브<br>동시 연결</span></div>
      <div>${icon('download')}<span>한 번 들은 트랙<br>오프라인 캐시</span></div>
    </div>
  </section>`;
}

function sampleBannerHTML() {
  return `<div class="sample-banner">
    ${icon('sparkle')}
    <span class="t">샘플 미리보기예요 · 드라이브를 연결하면 실제 작품이 보여요</span>
    <button class="sbtn accent" type="button" data-act="connect-jjoo">연결</button>
    <button class="scls" type="button" data-act="sample-off" aria-label="샘플 미리보기 끝내기">${icon('close')}</button>
  </div>`;
}

function renderLibrary() {
  const el = $('#view-library');
  if (!sampleMode && !realStore.sources.length) {
    el.innerHTML = onboardHTML();
    return;
  }
  if (filterSource !== 'all' && !store.source(filterSource)) filterSource = 'all';
  const works = filteredWorks();
  const banner = sampleMode ? sampleBannerHTML() : '';
  const mode = settings().viewMode === 'grid' ? 'grid' : 'flow';

  if (!works.length) {
    const reading = scanning.size > 0;
    el.innerHTML = `${banner}
      <div class="empty">
        <div class="e-ico">${icon(reading ? 'refresh' : 'headphone', reading ? 'spin' : '')}</div>
        <h3>${reading ? '작품을 읽어 오는 중이에요' : (filterSource !== 'all' ? '이 드라이브에는 작품이 없어요' : '작품이 아직 없어요')}</h3>
        <p>${reading ? '잠시만 기다려 주세요.' : '드라이브 폴더 안의 작품 폴더를 읽어 오면 여기에 쌓여요.'}</p>
      </div>`;
    return;
  }

  const chips = store.sources.length > 1 ? `
    <div class="chips" role="tablist" aria-label="드라이브 필터">
      <button class="chip ${filterSource === 'all' ? 'on' : ''}" type="button" data-act="filter" data-id="all">전체<span class="n">${activeWorks().length}</span></button>
      ${store.sources.map((s) => `<button class="chip ${filterSource === s.id ? 'on' : ''}" type="button" data-act="filter" data-id="${s.id}">${esc(s.label)}<span class="n">${store.worksOf(s.id).length}</span></button>`).join('')}
    </div>` : '';

  let body = '';
  if (mode === 'flow') {
    body = `${renderFlow()}
      <div class="sec-head"><h2>모든 작품</h2><span class="count">${works.length}개</span></div>
      <div class="worklist">${works.map(workRow).join('')}</div>`;
  } else {
    body = `
      <div class="sec-head"><h2>모든 작품</h2><span class="count">${works.length}개</span></div>
      <div class="wall">${works.map(workTile).join('')}</div>`;
  }

  el.innerHTML = `${banner}${chips}${body}`;
  wireImgFallbacks(el);
  if (mode === 'flow') {
    const stage = $('#flowStage');
    if (stage) { layoutFlow(); paintFlowCap(); bindFlowDrag(stage); queueNearFlowCovers(); }
  }
}

function renderFlow() {
  flowItems = carouselItems();
  if (!flowItems.length) return '';
  flowIndex = Math.max(0, Math.min(flowIndex, flowItems.length - 1));
  return `
    <div class="sec-head"><h2>최근 들은 작품</h2><span class="count">${flowItems.length}개 작품</span></div>
    <div class="flow" id="flow">
      <div class="flow-stage" id="flowStage" role="group" aria-label="최근 들은 작품 커버플로우" tabindex="0">
        ${flowItems.map((w, i) => `<button class="flow-card" type="button" data-act="flow-card" data-i="${i}" aria-label="${esc(w.name)} 표지">${coverHTML(w)}</button>`).join('')}
      </div>
      <div class="flow-cap" id="flowCap"></div>
    </div>`;
}

function layoutFlow() {
  const stage = $('#flowStage');
  if (!stage) return;
  const cards = $$('.flow-card', stage);
  const w = stage.clientWidth || 354;
  // v2.4.1: 가운데 1장 + 좌우 3장씩 = 7장이 한눈에 겹쳐 보이도록 간격을 좁혔다.
  //  · 가로 위치는 스테이지 폭에 비례 — 모바일 354px: 51 / 90 / 125px, 데스크톱 524px: 76 / 133 / 184px
  //  · 멀어질수록 회전각은 커지고(22→30→36°), 크기·높이(z)·불투명도는 작아진다.
  //  · |offset| >= 4 는 숨김(o = 0) — 스와이프하면 3번째 자리로 들어오며 나타난다.
  const d1 = Math.round(w * 0.145);
  const d2 = Math.round(w * 0.253);
  const d3 = Math.round(w * 0.352);
  const FLOW_PRESET = [
    { x: 0, z: 60, ry: 0, s: 1, o: 1 },
    { x: d1, z: -8, ry: 22, s: 0.88, o: 1 },
    { x: d2, z: -34, ry: 30, s: 0.8, o: 0.94 },
    { x: d3, z: -58, ry: 36, s: 0.72, o: 0.86 },
    { x: d3, z: -80, ry: 42, s: 0.64, o: 0 },
  ];
  const n = cards.length;
  cards.forEach((el) => {
    const i = Number(el.dataset.i);
    let off = i - flowIndex;
    if (n > 2) {
      if (off > n / 2) off -= n;
      if (off < -n / 2) off += n;
    }
    const a = Math.abs(off);
    const p = FLOW_PRESET[Math.min(a, 4)];
    const dir = off < 0 ? -1 : (off > 0 ? 1 : 0);
    const x = dir * p.x;
    // v2.5: 오른쪽 카드는 오른쪽 가장자리가 뒤로 가게(+rotateY), 왼쪽 카드는 왼쪽 가장자리가 뒤로 가게(-rotateY)
    // → 가운데 카드 뒤에서 부채처럼 바깥쪽으로 펼쳐지는 클래식 커버플로우 방향
    const ry = dir * p.ry;
    el.classList.toggle('on', a === 0);
    el.classList.toggle('side', a === 1);
    el.classList.toggle('far', a >= 2 && a <= 3);
    el.classList.toggle('near', a <= 3);
    el.style.setProperty('--x', `${x}px`);
    el.style.setProperty('--z', `${p.z}px`);
    el.style.setProperty('--ry', `${ry}deg`);
    el.style.setProperty('--s', String(p.s));
    el.style.opacity = String(p.o);
    el.style.zIndex = String(a === 0 ? 30 : Math.max(1, 20 - a));
    el.setAttribute('aria-hidden', a <= 3 ? 'false' : 'true');
    if (a === 0) el.setAttribute('aria-current', 'true'); else el.removeAttribute('aria-current');
  });
}

function paintFlowCap() {
  const cap = $('#flowCap');
  if (!cap || !flowItems.length) return;
  const work = flowItems[flowIndex];
  if (!work) return;
  const resume = findResume(work);
  // v2.3: 작품이 10개를 넘으면 점이 화면 끝까지 늘어서지 않도록 '1 / 30' 알약 숫자로 보여준다
  const n = flowItems.length;
  const indicator = n > 10
    ? `<div class="flow-count" aria-label="작품 ${flowIndex + 1} / ${n}"><b>${flowIndex + 1}</b><span>/ ${n}</span></div>`
    : `<div class="flow-dots" aria-hidden="true">${flowItems.map((_, i) => `<i class="${i === flowIndex ? 'on' : ''}"></i>`).join('')}</div>`;
  cap.innerHTML = `
    <h3>${esc(work.name)}</h3>
    <p>${esc(workMeta(work))}</p>
    ${indicator}
    <div class="flow-acts">
      <button class="btn primary" type="button" data-act="flow-play">${icon('play')}${resume ? '이어 듣기' : '재생'}</button>
      <button class="btn glass" type="button" data-act="flow-open">트랙 보기</button>
    </div>`;
}

function setFlow(i) {
  if (!flowItems.length) return;
  flowIndex = (i + flowItems.length) % flowItems.length;
  layoutFlow();
  paintFlowCap();
  queueNearFlowCovers();
}

const FLOW_TAP_SLOP = 10;      // 이보다 적게 움직이면 '짧은 탭'
const FLOW_SWIPE_MIN = 28;     // 좌우로 이 폭을 넘겨 끌면 다음 작품으로

function bindFlowDrag(stage) {
  stage.addEventListener('pointerdown', (e) => {
    if (e.isPrimary === false) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    flowClickSuppressUntil = 0;
    // 표지(.flow-card) 위던 빈 여백이던 어디서든 스와이프를 추적한다
    flowDrag = { id: e.pointerId, x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY, swiped: false, captured: false };
  });
  stage.addEventListener('pointermove', (e) => {
    const d = flowDrag;
    if (!d || e.pointerId !== d.id) return;
    d.lastX = e.clientX;
    d.lastY = e.clientY;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (Math.abs(dx) > FLOW_TAP_SLOP || Math.abs(dy) > FLOW_TAP_SLOP) d.swiped = true;
    // 가로로 끌기 시작하면 포인터를 스테이지가 잡아 카드 밖으로 나가도 놓치지 않는다
    if (!d.captured && Math.abs(dx) > FLOW_TAP_SLOP && Math.abs(dx) > Math.abs(dy)) {
      d.captured = true;
      try { stage.setPointerCapture(e.pointerId); } catch {}
    }
  });
  const finish = (e, cancelled) => {
    const d = flowDrag;
    if (!d || (e && e.pointerId !== undefined && e.pointerId !== d.id)) return;
    flowDrag = null;
    if (!d.swiped) return;                  // 짧은 탭 → 기존 flow-card click(옆 카드 회전/가운데 상세)
    const ex = cancelled ? d.lastX : e.clientX;
    const ey = cancelled ? d.lastY : e.clientY;
    const dx = ex - d.x;
    const dy = ey - d.y;
    flowClickSuppressUntil = Date.now() + 450;   // 스와이프 끝에 따라오는 click으로 작품이 열리지 않게
    if (cancelled || Math.abs(dx) <= Math.abs(dy)) return;   // 세로 끌기·취소는 스와이프가 아니다
    if (Math.abs(dx) > FLOW_SWIPE_MIN) setFlow(flowIndex + (dx < 0 ? 1 : -1));
  };
  stage.addEventListener('pointerup', (e) => finish(e, false));
  stage.addEventListener('pointercancel', (e) => finish(e, true));
  stage.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); setFlow(flowIndex - 1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); setFlow(flowIndex + 1); }
    else if (e.key === 'Enter') { e.preventDefault(); const w = flowItems[flowIndex]; if (w) openWorkScreen(w.id); }
  });
}

function workRow(work) {
  const n = (work.tracks || []).length;
  const pct = Math.round(store.workProgress(work) * 100);
  const scanningWork = !work.scannedAt;
  const resume = findResume(work);
  const maker = makerOf(work);
  const cast = castOfWork(work);
  const castLine = (maker || cast.length)
    ? `<span class="wi-cast">${maker ? `<span class="maker-badge sm">${esc(maker)}</span>` : ''}${cast.length ? `<span class="wi-cast-names">${esc(cast.slice(0, 3).join(' · '))}${cast.length > 3 ? ` 외 ${cast.length - 3}` : ''}</span>` : ''}</span>`
    : '';
  return `<div class="workitem" data-act="open-work" data-id="${work.id}" role="button" tabindex="0">
    ${coverHTML(work)}
    <span class="wi-main">
      <span class="wi-title">${esc(work.name)}</span>
      <span class="wi-meta"><span>${scanningWork ? '트랙 확인 중…' : n ? `트랙 ${n}` : '트랙 없음'}</span>${pct ? `<span class="dot"></span><span class="wi-pct">${pct}%</span>` : ''}</span>
      ${castLine}
      ${pct > 0 ? `<span class="wi-bar"><i style="width:${pct}%"></i></span>` : ''}
    </span>
    <button class="wi-play" type="button" data-act="row-play" data-id="${work.id}" aria-label="${esc(work.name)} ${resume ? '이어 듣기' : '재생'}">${icon('play')}</button>
  </div>`;
}

function workTile(work) {
  const pct = Math.round(store.workProgress(work) * 100);
  const n = (work.tracks || []).length;
  const maker = makerOf(work);
  return `<button class="tile" type="button" data-act="open-work" data-id="${work.id}">
    ${coverHTML(work)}
    <b>${esc(work.name)}</b>
    <small>트랙 ${n}${maker ? ` · ${esc(maker)}` : ''}${pct ? ` · ${pct}% 들음` : ''}</small>
    ${pct > 0 ? `<span class="tbar"><i style="width:${pct}%"></i></span>` : ''}
  </button>`;
}

/* =========================================================
   v2.5 성우별 보기 — data/cast.json (파일 태그 수정 없이)
   ---------------------------------------------------------
   · 작품 이름은 NFC·대소문자·공백·특수문자를 걷어 낸 키로 유연하게 연결한다
   · 스낵보이스처럼 폴더 자체가 성우 이름인 소스는 작품 이름이 성우 이름과
     정확히 같으면 그 성우 페이지에 함께 묶는다
   · 작품 상세의 '+ 성우'로 붙인 커스텀 성우는 store.customCast(이 기기에만)에 남는다
   ========================================================= */
const castNorm = (s) => String(s || '').normalize('NFC').toLowerCase().replace(/[^0-9a-z가-힣]+/g, '');

async function loadCastData() {
  try {
    const res = await fetch(BASE + 'data/cast.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error('cast ' + res.status);
    const json = await res.json();
    buildCastIndex(json);
    castLoaded = true;
    castLoadFailed = false;
  } catch (e) {
    castLoadFailed = true;
    console.warn('cast data', e);
  }
  if (view === 'cast') renderView({ refresh: true });
  else if (realStore.works.length || workOpen) scheduleRefresh();
}

function buildCastIndex(json) {
  const works = json && typeof json === 'object' && json.works && typeof json.works === 'object' ? json.works : {};
  const byName = new Map();
  const actors = new Map();
  for (const [name, info] of Object.entries(works)) {
    const cast = Array.isArray(info?.cast) ? info.cast.map((x) => String(x || '').trim()).filter(Boolean) : [];
    byName.set(castNorm(name), {
      cast,
      maker: String(info?.maker || '').trim(),
      author: String(info?.author || '').trim(),
      note: String(info?.note || '').trim(),
    });
    for (const a of cast) {
      const k = castNorm(a);
      if (k && !actors.has(k)) actors.set(k, a);
    }
  }
  castByName = byName;
  castActorNames = actors;
}

function castEntryFor(work) {
  if (!work || !castByName.size) return null;
  return castByName.get(castNorm(work.name)) || null;
}

function makerOf(work) {
  return castEntryFor(work)?.maker || '';
}

/** 작품 하나에 붙는 성우 목록 — 공식 성우진 + 성우 이름 폴더(스낵보이스) + 커스텀 태그 */
function castOfWork(work) {
  const out = [];
  const seen = new Set();
  const add = (n) => {
    const name = String(n || '').trim();
    const k = castNorm(name);
    if (!name || !k || seen.has(k)) return;
    seen.add(k);
    out.push(name);
  };
  const entry = castEntryFor(work);
  if (entry) entry.cast.forEach(add);
  const byFolder = castActorNames.get(castNorm(work?.name));
  if (byFolder) add(byFolder);
  for (const n of store.customCast(work?.id)) add(n);
  return out;
}

/** 지금 저장소의 작품을 성우별로 모은다 — 출연 편수 많은 순, 같으면 이름 순 */
function buildCastAggregate() {
  const map = new Map();
  const add = (name, work) => {
    const k = castNorm(name);
    if (!k) return;
    if (!map.has(k)) map.set(k, { name, works: [] });
    const g = map.get(k);
    if (!g.works.some((w) => w.id === work.id)) g.works.push(work);
  };
  for (const w of store.works) {
    const entry = castEntryFor(w);
    if (entry) for (const a of entry.cast) add(a, w);
    const byFolder = castActorNames.get(castNorm(w.name));
    if (byFolder) add(byFolder, w);
    for (const a of store.customCast(w.id)) add(a, w);
  }
  const list = Array.from(map.values()).map((g) => ({
    name: g.name,
    works: g.works.slice().sort((a, b) => (a.order || 0) - (b.order || 0) || nat(a.name, b.name)),
  }));
  list.forEach((g) => { g.count = g.works.length; });
  list.sort((a, b) => b.count - a.count || nat(a.name, b.name));
  return list;
}

function castRowHTML(g) {
  const [c1, c2] = U.gradientFor(g.name);
  const makers = Array.from(new Set(g.works.map(makerOf).filter(Boolean)));
  return `<button class="cast-row" type="button" data-act="cast-open" data-name="${esc(g.name)}">
    <span class="cast-ava" style="--c1:${c1};--c2:${c2}">${esc(initialOf(g.name))}</span>
    <span class="cast-main"><b>${esc(g.name)}</b>${makers.length ? `<small>${esc(makers.join(' · '))}</small>` : ''}</span>
    <span class="cast-count">${g.count}편</span>
    <span class="cast-chev">${icon('chev-right')}</span>
  </button>`;
}

function drawCastList() {
  const host = $('#castList');
  if (!host) return;
  const q = castNorm(castQuery);
  const all = buildCastAggregate();
  const list = q ? all.filter((g) => castNorm(g.name).includes(q)) : all;
  const count = $('#castCount');
  if (count) count.textContent = q ? `${list.length}명 / ${all.length}명` : `${all.length}명`;
  if (!list.length) {
    host.innerHTML = `<div class="empty" style="padding:30px 14px"><div class="e-ico">${icon('mic')}</div><h3>${q ? '일치하는 성우가 없어요' : '아직 성우 정보가 없어요'}</h3><p>${q ? '다른 이름으로 찾아보세요.' : '작품 상세 화면에서 <b>+ 성우</b>를 눌러 직접 추가할 수 있어요.'}</p></div>`;
    return;
  }
  host.innerHTML = `<div class="cast-list">${list.map(castRowHTML).join('')}</div>`;
}

function castWorkCard(work, current) {
  const entry = castEntryFor(work);
  const maker = entry?.maker || '';
  const cast = castOfWork(work);
  const n = (work.tracks || []).length;
  const pct = Math.round(store.workProgress(work) * 100);
  const chips = cast.map((name) => `<button class="cast-chip${castNorm(name) === castNorm(current) ? ' on' : ''}" type="button" data-act="cast-open" data-name="${esc(name)}">${esc(name)}</button>`).join('');
  return `<div class="cast-card" role="button" tabindex="0" data-act="open-work" data-id="${work.id}">
    ${coverHTML(work)}
    <span class="cc-main">
      <span class="cc-title">${esc(work.name)}</span>
      <span class="cc-badges">${maker ? `<span class="maker-badge">${esc(maker)}</span>` : ''}${entry?.author ? `<span class="cc-author">원작 ${esc(entry.author)}</span>` : ''}<span class="cc-meta">트랙 ${n}${pct ? ` · ${pct}% 들음` : ''}</span></span>
      ${chips ? `<span class="cc-cast">${chips}</span>` : ''}
    </span>
    <button class="wi-play" type="button" data-act="row-play" data-id="${work.id}" aria-label="${esc(work.name)} 재생">${icon('play')}</button>
  </div>`;
}

function renderCastDetail(el, g, all) {
  const rank = all.findIndex((x) => x.name === g.name) + 1;
  const makers = Array.from(new Set(g.works.map(makerOf).filter(Boolean)));
  const [c1, c2] = U.gradientFor(g.name);
  el.innerHTML = `
    <div class="cast-detail-head">
      <button class="icon-btn" type="button" data-act="cast-back" aria-label="성우 목록으로">${icon('chev-left')}</button>
      <span class="cast-ava lg" style="--c1:${c1};--c2:${c2}">${esc(initialOf(g.name))}</span>
      <div class="cdh-main">
        <h2>${esc(g.name)}</h2>
        <p>출연 ${g.count}편${rank ? ` · ${rank}위` : ''}${makers.length ? ` · ${esc(makers.join(' · '))}` : ''}</p>
      </div>
    </div>
    <div class="cast-works">${g.works.map((w) => castWorkCard(w, g.name)).join('')}</div>`;
}

function renderCast() {
  const el = $('#view-cast');
  if (!el) return;
  if (sampleMode) {
    el.innerHTML = `<div class="empty"><div class="e-ico">${icon('mic')}</div><h3>샘플에는 성우 정보가 없어요</h3><p>드라이브를 연결하면 53작품의<br>성우진을 이름별로 모아 볼 수 있어요.</p><button class="btn primary" type="button" data-act="connect-jjoo">${icon('drive')}드라이브 연결</button></div>`;
    return;
  }
  if (!castLoaded) {
    el.innerHTML = `<div class="empty"><div class="e-ico">${icon(castLoadFailed ? 'alert' : 'refresh', castLoadFailed ? '' : 'spin')}</div><h3>${castLoadFailed ? '성우 정보를 불러오지 못했어요' : '성우 정보를 불러오는 중…'}</h3><p>${castLoadFailed ? '잠시 후 다시 열어 주세요.' : '잠시만 기다려 주세요.'}</p></div>`;
    return;
  }
  const all = buildCastAggregate();
  if (castSel) {
    const g = all.find((x) => x.name === castSel);
    if (g) { renderCastDetail(el, g, all); wireImgFallbacks(el); return; }
    castSel = '';
  }
  el.innerHTML = `
    <div class="cast-search">
      <svg class="ic" aria-hidden="true"><use href="#i-search"/></svg>
      <input id="castSearch" type="search" value="${esc(castQuery)}" placeholder="성우 이름 검색" autocomplete="off" spellcheck="false" enterkeyhint="search" />
      <button class="cast-search-x" type="button" data-act="cast-clear" aria-label="검색 지우기" ${castQuery ? '' : 'hidden'}>${icon('close')}</button>
    </div>
    <div class="sec-head"><h2>출연 많은 성우</h2><span class="count" id="castCount"></span></div>
    <div id="castList"></div>`;
  drawCastList();
}

/** 작품 상세의 성우 칩 + 제작사 배지 (+ 성우 버튼은 상세에서만) */
function castBadgesHTML(work, { editable = false } = {}) {
  const entry = castEntryFor(work);
  const maker = entry?.maker || '';
  const cast = castOfWork(work);
  if (!maker && !cast.length && !editable) return '';
  const custom = new Set(store.customCast(work.id).map((x) => castNorm(x)));
  return `<div class="ws-cast">
    ${maker ? `<span class="maker-badge">${esc(maker)}</span>` : ''}
    ${cast.map((n) => `<button class="cast-chip${custom.has(castNorm(n)) ? ' custom' : ''}" type="button" data-act="cast-open" data-name="${esc(n)}">${esc(n)}</button>`).join('')}
    ${editable ? `<button class="cast-add" type="button" data-act="cast-edit" data-id="${work.id}">${icon('plus')}성우</button>` : ''}
  </div>`;
}

function openCastByName(name) {
  const key = String(name || '').trim();
  if (!key) return;
  castSel = key;
  castQuery = '';
  if (workOpen) closeWorkScreen(false, { instant: true });
  if (view !== 'cast') setView('cast');
  else renderView();
  window.scrollTo(0, 0);
}

function openCastEditSheet(workId) {
  const work = store.work(workId);
  if (!work) return;
  const entry = castEntryFor(work);
  const official = entry ? entry.cast : [];
  const customHTML = () => {
    const cur = store.customCast(workId);
    return cur.length
      ? cur.map((n) => `<span class="cast-chip custom">${esc(n)}<button type="button" data-x="rm" data-name="${esc(n)}" aria-label="${esc(n)} 빼기">${icon('close')}</button></span>`).join('')
      : '<span class="hint">아직 없어요.</span>';
  };
  const { el } = openSheet({
    title: '성우 직접 추가',
    desc: `‘${esc(work.name)}’에 성우를 톡 붙여요. 직접 추가한 성우는 이 기기에만 저장돼요.`,
    body: `
      ${official.length ? `<div class="field"><label>공식 성우</label><div class="cast-edit-chips">${official.map((n) => `<span class="cast-chip static">${esc(n)}</span>`).join('')}</div></div>` : ''}
      <div class="field">
        <label for="castAddInput">성우 이름</label>
        <div class="cast-add-row">
          <input class="input" id="castAddInput" placeholder="예: 손수호, 박성영" autocomplete="off" spellcheck="false" />
          <button class="btn primary sm" type="button" data-x="add">${icon('plus')}추가</button>
        </div>
        <p class="hint">쉼표로 여러 명을 한 번에 넣을 수 있어요.</p>
      </div>
      <div class="field"><label>내가 추가한 성우</label><div class="cast-edit-chips" id="customCastList">${customHTML()}</div></div>`,
    foot: `<button class="btn ghost" type="button" data-x="close">닫기</button>`,
  });
  const input = el.querySelector('#castAddInput');
  const listEl = el.querySelector('#customCastList');
  const refresh = () => {
    listEl.innerHTML = customHTML();
    if (workOpen === workId) renderWorkPage(true);
    if (view === 'cast') renderView({ refresh: true });
    renderTopbar();
  };
  const addNames = () => {
    const names = input.value.split(/[,，、\n]+/).map((s) => s.trim()).filter(Boolean);
    if (!names.length) { toast('성우 이름을 입력해 주세요.', { error: true }); input.focus(); return; }
    const before = store.customCast(workId).length;
    const saved = store.setCustomCast(workId, [...store.customCast(workId), ...names]);
    input.value = '';
    refresh();
    toast(saved.length > before ? `성우 ${saved.length - before}명을 추가했어요` : '이미 추가된 성우예요');
  };
  el.querySelector('[data-x="add"]').onclick = addNames;
  el.querySelector('[data-x="close"]').onclick = () => closeSheet();
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addNames(); } });
  listEl.addEventListener('click', (e) => {
    const rm = e.target.closest('[data-x="rm"]');
    if (!rm) return;
    store.removeCustomCast(workId, rm.dataset.name);
    refresh();
    toast('성우를 뺐어요');
  });
}

/* =========================================================
   작품 상세 페이지 시트
   ========================================================= */
function groupTracks(work) {
  const map = new Map();
  for (const t of work.tracks || []) {
    const key = t.sub || '';
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(t);
  }
  return Array.from(map.entries()).map(([sub, tracks]) => ({ sub, tracks }));
}

function openWorkScreen(id) {
  const work = store.work(id);
  if (!work) return;
  const page = $('#workPage');
  if (workOpen === id && !page.hidden) { renderWorkPage(); return; }
  workOpen = id;
  renderWorkPage();
  page.hidden = false;
  requestAnimationFrame(() => requestAnimationFrame(() => page.classList.add('open')));
  try { history.pushState({ trackdeck: 'work', id }, ''); } catch {}
  if (!work.scannedAt) ensureWorkTracks(work).then(() => { if (workOpen === id) renderWorkPage(true); }).catch(handleDriveError);
}

function closeWorkScreen(fromHistory = false, { instant = false } = {}) {
  const page = $('#workPage');
  if (!workOpen && page.hidden) return;
  workOpen = null;
  page.classList.remove('open');
  const clear = () => { if (!workOpen) { page.hidden = true; page.innerHTML = ''; } };
  if (instant) clear(); else setTimeout(clear, 520);
  if (!fromHistory && history.state?.trackdeck === 'work') {
    closingUI = true;
    try { history.back(); } catch {}
  }
}

function renderWorkPage(keepScroll = false) {
  const el = $('#workPage');
  const work = store.work(workOpen);
  if (!work) { el.hidden = true; return; }
  const source = store.source(work.sourceId);
  const top = keepScroll ? (el.querySelector('.page-scroll')?.scrollTop || 0) : 0;
  const groups = groupTracks(work);
  const nowId = player?.current?.track?.id;
  const resume = findResume(work);
  const pct = Math.round(store.workProgress(work) * 100);
  const n = (work.tracks || []).length;

  let trackNo = 0;
  const tracksHTML = groups.length ? groups.map((g) => {
    const rows = g.tracks.map((t) => {
      trackNo += 1;
      const pos = store.position(t.id);
      const dur = t.duration || pos?.d || 0;
      const ratio = dur ? Math.min(1, (pos?.t || 0) / dur) : 0;
      const done = ratio >= 0.95;
      const isNow = t.id === nowId;
      return `<div class="trow ${isNow ? 'now' : ''}" data-act="play-track" data-wi="${work.id}" data-ti="${t.id}" role="button" tabindex="0">
        <span class="ti">${isNow ? '<span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>' : trackNo}</span>
        <span class="tn">
          <b>${esc(t.name)}</b>
          ${pos && pos.t > 8 && !done ? `<small>${fmtTime(pos.t)} 지점에서 멈춤</small>` : ''}
        </span>
        ${ratio > 0 && !done ? `<span class="pos"><i style="width:${ratio * 100}%"></i></span>` : ''}
        ${done && !isNow ? `<span class="dur done">${icon('check')}</span>` : `<span class="dur">${dur ? fmtTime(dur) : ''}</span>`}
        <button class="tadd" type="button" data-act="queue-add" data-wi="${work.id}" data-ti="${t.id}" aria-label="재생목록에 담기">${icon('queue-plus')}</button>
      </div>`;
    }).join('');
    return `<div class="tgroup">
      <div class="tgroup-head"><h3>${esc(g.sub || (groups.length > 1 ? '본편' : '트랙'))}</h3><span class="ln"></span><span class="n">${g.tracks.length}</span></div>
      <div class="tlist">${rows}</div>
    </div>`;
  }).join('') : `<div class="empty" style="padding:30px 10px">
      <div class="e-ico">${icon(work.scannedAt ? 'headphone' : 'refresh', work.scannedAt ? '' : 'spin')}</div>
      <h3>${work.scannedAt ? '오디오 파일이 없어요' : '트랙을 읽는 중…'}</h3>
      <p>${work.scannedAt ? '이 폴더에 mp3·m4a 파일이 있는지 확인해 주세요.' : '잠시만 기다려 주세요.'}</p>
    </div>`;

  el.innerHTML = `<div class="page-sheet">
    <div class="page-head">
      <button class="icon-btn" type="button" data-act="close-work" aria-label="뒤로">${icon('chev-left')}</button>
      <span class="sp"></span>
      <button class="icon-btn" type="button" data-act="work-more" aria-label="작품 메뉴">${icon('more')}</button>
    </div>
    <div class="page-scroll">
      <div class="ws-hero">
        ${coverHTML(work)}
        <h1>${esc(work.name)}</h1>
        <p class="meta">${source && source.kind !== 'sample' ? `${esc(source.label)} · ` : ''}${esc(workMeta(work))}</p>
        ${castBadgesHTML(work, { editable: true })}
        ${pct > 0 ? `<div class="ws-progress"><span>${pct}%</span><span class="bar"><i style="width:${pct}%"></i></span><span>${n}트랙</span></div>` : ''}
      </div>
      <div class="ws-acts">
        <button class="btn primary" type="button" data-act="work-play">${icon('play')}${resume ? '이어 듣기' : '처음부터 재생'}</button>
        <button class="btn glass icononly" type="button" data-act="work-queue-all" aria-label="이 작품 전체를 재생목록에 담기" title="전체를 재생목록에 담기">${icon('queue-plus')}</button>
      </div>
      ${tracksHTML}
    </div>
  </div>`;
  if (keepScroll) {
    const sc = el.querySelector('.page-scroll');
    if (sc) sc.scrollTop = top;
  }
  wireImgFallbacks(el);
}

/* =========================================================
   재생
   ========================================================= */
let cacheChain = Promise.resolve();
const cacheQueued = new Set();

/** 한 번 들은 트랙을 IndexedDB playCache에 조용히 저장한다 (한 번에 하나씩) */
function queueCache(source, track) {
  if (!source || !track?.id) return;
  if (source.kind !== 'oauth' && source.kind !== 'public') return;
  if (cacheQueued.has(track.id)) return;
  cacheQueued.add(track.id);
  cacheChain = cacheChain.then(async () => {
    try {
      const already = await Cache.cacheGet(track.id, { size: track.size });
      if (already) return;
      const url = drive.streamUrl(source, track.id);
      await Cache.cacheFromUrl(track.id, url, {
        size: track.size,
        meta: { trackName: track.name },
      });
    } catch {} finally { cacheQueued.delete(track.id); }
  });
}

function setupPlayer() {
  player = new Player({
    audio: $('#audio'),
    resolver: {
      async resolve(source, track) {
        if (!source || !track) return null;
        if (source.kind === 'sample') {
          const url = sampleAudioUrl(track);
          return url ? { url } : null;
        }
        const cached = await Cache.cacheGet(track.id, { size: track.size });
        if (cached && cached.blob) {
          const url = URL.createObjectURL(cached.blob);
          return { url, fromCache: true };
        }
        queueCache(source, track);
        return null;   // → player가 스트리밍 주소로 재생
      },
      url(source, track) { return drive.streamUrl(source, track.id); },
      blob(source, track) { return drive.blob(source, track.id); },
    },
    onPosition(track, t, d) {
      store.setPosition(track.id, t, d);
      if (d && Math.abs((track.duration || 0) - d) > 0.6) track.duration = d;
      saveSoon();
    },
    onDuration(track, d) { track.duration = d; saveSoon(); },
    onNotice(msg) { toast(msg, { ms: 2800 }); },
    onRecent(item) {
      store.bumpRecent(item.work.id, item.track.id);
      if (view === 'queue') scheduleRefresh();
    },
  });
  player.addEventListener('state', () => {
    updatePlayerUI();
    updateMini();
    if (view === 'queue') scheduleRefresh();
  });
  player.addEventListener('time', () => { paintTime(); });
  player.addEventListener('tick', () => { updateSleepLabel(); });
  player.addEventListener('track', () => {
    updatePlayerUI();
    updateMini();
    updateMediaSession();
    saveSoon();
  });
  player.addEventListener('finished', () => { updatePlayerUI(); updateMini(); });
  bindPlayerControls();
}

function sourceFor(work) { return store.source(work?.sourceId); }

async function playWork(work, index = 0, { seekTo = null, ab = null, autoplay = true } = {}) {
  if (!work) return;
  try { if (!work.scannedAt || !(work.tracks || []).length) await ensureWorkTracks(work); } catch (e) { handleDriveError(e); return; }
  if (!(work.tracks || []).length) { toast('재생할 트랙이 없어요.', { error: true }); return; }
  const source = sourceFor(work);
  if (!source) { toast('드라이브 연결을 찾을 수 없어요.', { error: true }); return; }
  const items = work.tracks.map((t) => ({ track: t, work, source, resumeAt: 0 }));
  const i = Math.max(0, Math.min(index, items.length - 1));
  let startAt = seekTo;
  if (startAt == null) {
    const p = store.position(items[i].track.id);
    const d = items[i].track.duration || p?.d || 0;
    if (p && d && p.t > 8 && p.t < d - 8) startAt = p.t;
  }
  player.loadQueue(items, i, { autoplay, seekTo: startAt });
  if (ab) player.setAB(ab.a, ab.b); else player.clearAB();
  updatePlayerUI();
  updateMini();
  openPlayer();
}

/** 선택한 트랙 하나만 재생 — 화면 목록 전체를 재생목록에 넣지 않는다 */
async function playTrackOnly(work, trackId, { seekTo = null, open = true } = {}) {
  if (!work) return;
  try { if (!work.scannedAt || !(work.tracks || []).length) await ensureWorkTracks(work); } catch (e) { handleDriveError(e); return; }
  const track = (work.tracks || []).find((t) => t.id === trackId);
  if (!track) { toast('트랙을 찾을 수 없어요.', { error: true }); return; }
  const source = sourceFor(work);
  if (!source) { toast('드라이브 연결을 찾을 수 없어요.', { error: true }); return; }
  let startAt = seekTo;
  if (startAt == null) {
    const p = store.position(track.id);
    const d = track.duration || p?.d || 0;
    if (p && d && p.t > 8 && p.t < d - 8) startAt = p.t;
  }
  player.loadOne({ track, work, source, resumeAt: 0 }, { autoplay: true, seekTo: startAt });
  player.clearAB();
  updatePlayerUI();
  updateMini();
  if (open) openPlayer();
}

function resumeWork(work) {
  if (!work) return;
  const r = findResume(work);
  playWork(work, r ? r.index : 0);
}

function enqueueTrack(work, trackId) {
  if (!work) return;
  const track = (work.tracks || []).find((t) => t.id === trackId);
  const source = sourceFor(work);
  if (!track || !source) return;
  const n = player.enqueue({ track, work, source, resumeAt: 0 });
  toast(`재생목록에 담았어요 · ${n}개`);
  if (view === 'queue') renderView({ refresh: true });
}

function enqueueWork(work) {
  if (!work) return;
  const source = sourceFor(work);
  if (!source || !(work.tracks || []).length) { toast('담을 트랙이 없어요.', { error: false }); return; }
  let n = player.queue.length;
  for (const t of work.tracks) n = player.enqueue({ track: t, work, source, resumeAt: 0 });
  toast(`‘${work.name}’ ${work.tracks.length}트랙을 재생목록에 담았어요`);
  if (view === 'queue') renderView({ refresh: true });
}

/* ---------- 플레이어 오버레이 ---------- */
function playerIsOpen() { return $('#player')?.classList.contains('open'); }

function openPlayer() {
  const el = $('#player');
  if (!el) return;
  if (playerIsOpen()) { updatePlayerUI(); updateMini(); return; }
  el.hidden = false;
  $('#playerSheet').classList.remove('full');
  $('#playerSheet').style.transform = '';
  updatePlayerUI();
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('open')));
  try { history.pushState({ trackdeck: 'player' }, ''); } catch {}
  updateMini();
}

function closePlayer(fromHistory = false) {
  if (!playerIsOpen()) return;
  const el = $('#player');
  el.classList.remove('open');
  $('#playerSheet').classList.remove('full');
  setTimeout(() => { if (!playerIsOpen()) el.hidden = true; }, 560);
  updateMini();
  if (!fromHistory && history.state?.trackdeck === 'player') {
    closingUI = true;
    try { history.back(); } catch {}
  }
}

function setPlayerFull(full) {
  const sheet = $('#playerSheet');
  sheet.classList.remove('dragging');
  sheet.style.transform = '';
  sheet.classList.toggle('full', !!full);
  if (playerIsOpen()) updatePlayerUI();
}

window.addEventListener('popstate', () => {
  if (closingUI) { closingUI = false; return; }
  if (cmdOpen) { closeSearch(true); return; }
  if (workOpen) { closeWorkScreen(true); return; }
  if (playerIsOpen()) closePlayer(true);
});

const artCache = new Map();
function artworkDataUrl(work) {
  const key = work?.id || work?.name || 'x';
  if (artCache.has(key)) return artCache.get(key);
  try {
    const c = document.createElement('canvas');
    c.width = 512; c.height = 512;
    const g = c.getContext('2d');
    const [c1, c2] = gradient(work);
    const lg = g.createLinearGradient(0, 0, 512, 512);
    lg.addColorStop(0, c1); lg.addColorStop(1, c2);
    g.fillStyle = lg; g.fillRect(0, 0, 512, 512);
    g.fillStyle = 'rgba(255,255,255,.94)';
    g.font = '800 230px -apple-system, "Pretendard Variable", "Noto Sans KR", sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(initialOf(work?.name), 256, 272);
    const url = c.toDataURL('image/png');
    artCache.set(key, url);
    return url;
  } catch { return ''; }
}

function updateMediaSession() {
  const item = player?.current;
  if (!item) return;
  const src = settings().artHidden ? '' : coverSrc(item.work);
  const art = [];
  if (src) art.push({ src, sizes: '512x512' });
  const gen = artworkDataUrl(item.work);
  if (gen) art.push({ src: gen, sizes: '512x512', type: 'image/png' });
  player.updateMediaMeta({ title: item.track.name, artist: item.work.name, artwork: art });
}

function formatRate(r) {
  const n = Math.round(Number(r) * 100) / 100;
  return (Math.round(n * 10) === n * 10 ? n.toFixed(1) : String(n)) + 'x';
}

function updatePlayerUI() {
  if (!player) return;
  const item = player.current;
  const backLabel = $('#backLabel');
  const fwdLabel = $('#fwdLabel');
  if (backLabel) backLabel.textContent = String(settingsSkip());
  if (fwdLabel) fwdLabel.textContent = String(settingsSkip());
  if (!item) {
    $('#npWork').textContent = '';
    $('#npTrack').textContent = '재생할 트랙을 골라 주세요';
    $('#npSub').textContent = '';
    paintTime(true);
    return;
  }
  const { work, track, source } = item;
  $('#npWork').textContent = work.name;
  $('#npTrack').textContent = track.name;
  $('#npSub').textContent = [track.sub, source && source.kind !== 'sample' ? source.label : '샘플 미리보기'].filter(Boolean).join(' · ');
  const eyebrow = `${player.playing ? '재생 중' : '일시정지'}${player.queue.length > 0 ? ` · ${player.index + 1}/${player.queue.length}` : ''}`;
  $('#playerEyebrow').textContent = eyebrow;

  /* 앨범아트 */
  const art = $('#art');
  const [c1, c2] = gradient(work);
  art.style.setProperty('--c1', c1);
  art.style.setProperty('--c2', c2);
  const hidden = !!settings().artHidden;
  $('#artWrap').classList.toggle('off', hidden);
  const artKey = `${work.id}|${work.coverId || ''}|${hidden ? 'h' : 'a'}|${coverBlobs.get(coverKey(work)) ? 'b' : 'n'}|${apicUrls.get(work.id) ? 'p' : (apicNone.has(work.id) || apicFailed.has(work.id) ? 'x' : 'n')}`;
  if (art.dataset.artKey !== artKey) {
    art.dataset.artKey = artKey;
    art.classList.remove('cover-broken');
    const imgHtml = hidden ? '' : coverImgHTML(work, { lazy: false });
    art.innerHTML = imgHtml || `<span class="initial">${esc(initialOf(work.name))}</span>`;
    wireImgFallbacks(art);
  }
  const btnArt = $('#btnArt');
  btnArt.setAttribute('aria-pressed', String(!hidden));
  btnArt.classList.toggle('on', !hidden);

  /* 재생 버튼 */
  $('#btnPlay').innerHTML = icon(player.playing ? 'pause' : 'play');
  $('#btnPlay').setAttribute('aria-label', player.playing ? '일시정지' : '재생');

  /* 반복 */
  const repeatMap = { off: ['반복 끔', 'repeat', false], all: ['전체 반복', 'repeat', true], one: ['한 곡 반복', 'repeat-one', true] };
  const [rl, ri, ron] = repeatMap[player.repeat] || repeatMap.off;
  $('#repeatLabel').textContent = rl;
  $('#btnRepeat').classList.toggle('on', ron);
  $('#btnRepeat').querySelector('use').setAttribute('href', '#i-' + ri);

  /* 배속 */
  $('#speedLabel').textContent = formatRate(player.rate);

  /* A-B */
  const { a, b, active } = player.ab;
  $('#aTime').textContent = a != null ? fmtTime(a) : '--:--';
  $('#bTime').textContent = b != null ? fmtTime(b) : '--:--';
  $('#abA').classList.toggle('set', a != null);
  $('#abB').classList.toggle('set', b != null);
  const loopOn = !!(active && b != null);
  $('#abLoop').textContent = loopOn ? '반복 중' : '반복 켜기';
  $('#abLoop').classList.toggle('off', !loopOn);
  $('#abbox').classList.toggle('loop', loopOn);
  $('#abState').textContent = b != null ? (loopOn ? 'A↔B 반복 중' : 'A-B 준비됨') : (a != null ? 'A 지점만 지정' : '대기');
  $('#abHint').textContent = b != null
    ? (loopOn ? `${fmtTime(a)} ~ ${fmtTime(b)} 구간을 반복하고 있어요.` : 'B 끝을 잡았어요. 반복을 켜면 그 구간만 돌아요.')
    : (a != null ? 'B 끝을 잡으면 바로 A↔B 반복이 시작돼요.' : 'A와 B를 잡으면 그 구간만 반복해요.');
  $('#abHint').classList.toggle('warn', b == null && a != null);

  renderSegments();
  paintTime(true);
  updateSleepLabel();
}

function updateSleepLabel() {
  const label = $('#sleepLabel');
  const btn = $('#btnSleep');
  if (!label || !btn || !player) return;
  if (player.sleep.mode === 'min') {
    label.textContent = fmtClock(player.sleepRemaining());
    btn.classList.add('on');
  } else if (player.sleep.mode === 'track') {
    label.textContent = '트랙 끝';
    btn.classList.add('on');
  } else {
    label.textContent = '타이머';
    btn.classList.remove('on');
  }
}

function paintTime(force = false) {
  if (!player) return;
  const nowMs = performance.now();
  if (!force && nowMs - lastPaint < 70) return;
  lastPaint = nowMs;
  const d = player.duration || 0;
  const t = player.time || 0;
  const ratio = d ? Math.min(1, t / d) : 0;
  const tn = $('#timeNow'); const tt = $('#timeTotal');
  if (tn) tn.textContent = fmtTime(t);
  if (tt) tt.textContent = d ? fmtTime(d) : '--:--';
  if (!seeking) { const r = $('#seekRange'); if (r) r.value = String(Math.round(ratio * 1000)); }
  const fill = $('#seekFill'); if (fill) fill.style.width = `${ratio * 100}%`;
  const thumb = $('#seekThumb'); if (thumb) thumb.style.left = `${ratio * 100}%`;
  const { a, b } = player.ab || {};
  const abEl = $('#seekAB');
  if (abEl) {
    if (a != null && b != null && d) {
      const left = Math.min(100, a / d * 100);
      const width = Math.max(0.8, Math.min(100 - left, (b - a) / d * 100));
      abEl.hidden = false; abEl.style.left = `${left}%`; abEl.style.width = `${width}%`;
    } else abEl.hidden = true;
  }
  const markA = $('#seekA'); const markB = $('#seekB');
  if (markA) { if (a != null && d) { markA.hidden = false; markA.style.left = `${Math.min(100, a / d * 100)}%`; } else markA.hidden = true; }
  if (markB) { if (b != null && d) { markB.hidden = false; markB.style.left = `${Math.min(100, b / d * 100)}%`; } else markB.hidden = true; }
  const bar = $('#miniBar');
  if (bar) bar.style.width = `${ratio * 100}%`;
}

function renderSegments() {
  const list = $('#segList');
  const empty = $('#segEmpty');
  const count = $('#segCount');
  if (!list) return;
  const item = player?.current;
  if (!item) { list.innerHTML = ''; if (empty) empty.hidden = false; if (count) count.textContent = ''; return; }
  const segs = store.segmentsForTrack(item.track.id);
  if (count) count.textContent = segs.length ? `${segs.length}개` : '';
  if (empty) empty.hidden = segs.length > 0;
  const { a, b } = player.ab || {};
  list.innerHTML = segs.map((g) => {
    const q = (g.quote || '').trim();
    const memo = (g.memo || '').trim();
    const isCur = a != null && Math.abs(a - g.a) < 0.05 && ((b == null && g.b == null) || (b != null && g.b != null && Math.abs(b - g.b) < 0.05));
    return `<li class="seg ${isCur ? 'current' : ''}" data-act="seg-play" data-id="${g.id}" role="button" tabindex="0">
      <span class="st">${esc(fmtStamp(g))}</span>
      <span class="sb">${q ? `<q>${esc(q)}</q>` : ''}${memo ? `<b>${esc(memo)}</b>` : (q ? '' : `<b class="quote-only">메모 없음</b>`)}</span>
      <span class="s-side">${g.b != null ? '<span class="s-loop">A↔B</span>' : ''}<button class="sdel" type="button" data-act="seg-del" data-id="${g.id}" aria-label="구간 삭제">${icon('trash')}</button></span>
    </li>`;
  }).join('');
}

function pulse(el) {
  if (!el) return;
  el.classList.remove('pulse');
  void el.offsetWidth;
  el.classList.add('pulse');
}

function quickSaveSegment() {
  const item = player?.current;
  if (!item) { toast('재생 중인 트랙이 없어요.'); return; }
  const { a, b } = player.ab || {};
  const useAB = a != null && b != null && b > a + 0.5;
  const start = Math.max(0, useAB ? a : player.time);
  const end = useAB ? b : null;
  const seg = store.addSegment({ workId: item.work.id, trackId: item.track.id, a: start, b: end, quote: '', memo: '', isPrivate: true });
  pulse($('#btnMark'));
  toast(useAB ? `구간을 저장했어요 · ${fmtStamp(seg)}` : `지점을 저장했어요 · ${fmtTime(seg.a)}`, {
    action: { label: '메모 달기', fn: () => editSegmentSheet(seg.id) },
  });
  renderSegments();
  if (view === 'bookmarks') renderView({ refresh: true });
}

/* ---------- 플레이어 조작 ---------- */
function bindPlayerControls() {
  $('#btnClosePlayer').onclick = () => closePlayer();
  $('#playerScrim').onclick = () => closePlayer();
  $('#btnPlay').onclick = () => player.toggle();
  $('#btnPrev').onclick = () => player.prev();
  $('#btnNext').onclick = () => player.next({ manual: true });
  $('#btnBack').onclick = () => player.skip(-settingsSkip());
  $('#btnFwd').onclick = () => player.skip(settingsSkip());
  $('#btnRepeat').onclick = () => player.cycleRepeat();
  $('#btnSpeed').onclick = () => openSpeedSheet();
  $('#btnArt').onclick = () => toggleArt();
  $('#btnSleep').onclick = () => openSleepSheet();
  $('#btnMark').onclick = () => quickSaveSegment();
  $('#btnTrackList').onclick = () => { const w = player?.current?.work; if (w) openWorkScreen(w.id); };

  $('#abA').onclick = () => {
    player.setABPoint('a');
    toast(`A 지점 ${fmtTime(player.ab.a)}`);
  };
  $('#abB').onclick = () => {
    player.setABPoint('b');
    if (player.ab.b != null) toast(`B 지점 ${fmtTime(player.ab.b)} · A↔B 반복 시작`);
  };
  $('#abLoop').onclick = () => {
    if (player.ab.b == null) { toast('먼저 A와 B를 잡아 주세요.'); return; }
    player.toggleAB();
  };
  $('#abClear').onclick = () => {
    if (player.ab.a == null && player.ab.b == null) return;
    player.clearAB();
    toast('A-B 구간을 해제했어요');
  };

  const range = $('#seekRange');
  const seekTrack = $('#seekTrack');
  range.addEventListener('pointerdown', () => { seeking = true; seekTrack.classList.add('drag'); });
  range.addEventListener('input', () => {
    seeking = true;
    const d = player.duration || 0;
    const t = d * (Number(range.value) / 1000);
    $('#timeNow').textContent = fmtTime(t);
    $('#seekFill').style.width = `${Number(range.value) / 10}%`;
    $('#seekThumb').style.left = `${Number(range.value) / 10}%`;
  });
  const applySeek = () => {
    seekTrack.classList.remove('drag');
    if (!seeking) return;
    seeking = false;
    const d = player.duration || 0;
    const t = d * (Number(range.value) / 1000);
    player.seek(t);
  };
  range.addEventListener('change', applySeek);
  range.addEventListener('pointerup', applySeek);
  range.addEventListener('touchend', applySeek);

  /* Vaul 스타일 드래그: 핸들을 아래로 끌면 닫기, 위로 끌면 확장 */
  const grip = $('#playerGrip');
  const sheet = $('#playerSheet');
  let drag = null;
  grip.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    const isFull = sheet.classList.contains('full');
    drag = { startY: e.clientY, startAt: performance.now(), isFull, moved: false };
    sheet.classList.add('dragging');
    try { grip.setPointerCapture(e.pointerId); } catch {}
  });
  grip.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dy = e.clientY - drag.startY;
    if (Math.abs(dy) > 4) drag.moved = true;
    const t = drag.isFull ? Math.max(-24, dy) : Math.max(-120, dy);
    sheet.style.transform = `translate(-50%, ${t}px)`;
  });
  const endDrag = (e) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    const dy = (e.clientY ?? d.startY) - d.startY;
    const dt = Math.max(1, performance.now() - d.startAt);
    const v = dy / dt;
    sheet.classList.remove('dragging');
    sheet.style.transform = '';
    if (!d.moved) {
      if (d.isFull) setPlayerFull(false);
      return;
    }
    if (!d.isFull) {
      if (dy < -55 || v < -0.45) setPlayerFull(true);
      else if (dy > 120 || v > 0.85) closePlayer();
    } else if (dy > 85 || v > 0.65) {
      setPlayerFull(false);
    }
  };
  grip.addEventListener('pointerup', endDrag);
  grip.addEventListener('pointercancel', () => {
    if (!drag) return;
    drag = null;
    sheet.classList.remove('dragging');
    sheet.style.transform = '';
  });
}

function toggleArt() {
  const next = !settings().artHidden;
  setSetting('artHidden', next);
  applyArt();
  updatePlayerUI();
  renderView({ refresh: true });
  if (workOpen) renderWorkPage(true);
  updateMediaSession();
  toast(next ? '앨범아트를 숨겼어요' : '앨범아트를 다시 보여요');
}

function updateMini() {
  const mini = $('#mini');
  if (!mini) return;
  const item = player?.current;
  const open = playerIsOpen();
  if (!item || open) { mini.hidden = true; return; }
  const wasHidden = mini.hidden;
  mini.hidden = false;
  $('#miniTrack').textContent = item.track.name;
  $('#miniWork').textContent = item.work.name;
  $('#miniPlay').innerHTML = icon(player.playing ? 'pause' : 'play');
  $('#miniPlay').setAttribute('aria-label', player.playing ? '일시정지' : '재생');
  const [c1, c2] = gradient(item.work);
  const artEl = $('#miniArt');
  artEl.style.setProperty('--c1', c1);
  artEl.style.setProperty('--c2', c2);
  const hidden = !!settings().artHidden;
  const miniKey = `${item.work.id}|${item.work.coverId || ''}|${hidden ? 'h' : 'a'}|${coverBlobs.get(coverKey(item.work)) ? 'b' : 'n'}|${apicUrls.get(item.work.id) ? 'p' : (apicNone.has(item.work.id) || apicFailed.has(item.work.id) ? 'x' : 'n')}`;
  if (artEl.dataset.artKey !== miniKey) {
    artEl.dataset.artKey = miniKey;
    artEl.classList.remove('cover-broken');
    const imgHtml = hidden ? '' : coverImgHTML(item.work, { lazy: false });
    artEl.innerHTML = imgHtml || `<span>${esc(initialOf(item.work.name))}</span>`;
    wireImgFallbacks(artEl);
  }
  const d = player.duration || 0;
  const bar = $('#miniBar');
  if (bar) bar.style.width = `${(d ? Math.min(1, player.time / d) : 0) * 100}%`;
  if (wasHidden) { mini.style.animation = 'none'; void mini.offsetWidth; mini.style.animation = ''; }
}

/* ---------- 플레이어 시트들 ---------- */
function openSpeedSheet() {
  const { el } = openSheet({
    title: '재생 속도',
    desc: '목소리 높낮이는 그대로 두고 속도만 바꿔요.',
    body: `<div class="picker" id="speedPick">${SPEEDS.map((s) => `<button type="button" data-s="${s}" class="${Math.abs(player.rate - s) < 0.01 ? 'on' : ''}">${formatRate(s)}</button>`).join('')}</div>`,
  });
  el.querySelectorAll('[data-s]').forEach((b) => {
    b.onclick = () => { player.setRate(Number(b.dataset.s)); closeSheet(); };
  });
}

function openSleepSheet() {
  const cur = player.sleep;
  const opts = [
    { k: 15, t: '15분' }, { k: 30, t: '30분' }, { k: 60, t: '60분' },
    { k: 'track', t: '트랙 끝' }, { k: 'off', t: '해제' },
  ];
  const { el } = openSheet({
    title: '수면 타이머',
    desc: '정한 시간이 지나면 재생을 멈춰요.',
    body: `<div class="optlist">${opts.map((o) => {
      const on = o.k === 'off' ? !cur.mode : (o.k === 'track' ? cur.mode === 'track' : cur.mode === 'min' && cur.minutes === o.k);
      return `<button type="button" class="opt ${on ? 'on' : ''}" data-k="${o.k}">${o.t}${on ? `<span class="tick">${icon('check')}</span>` : ''}</button>`;
    }).join('')}</div>`,
  });
  el.querySelectorAll('[data-k]').forEach((b) => {
    b.onclick = () => {
      const k = b.dataset.k;
      player.setSleep(k === 'off' ? 0 : (k === 'track' ? 'track' : Number(k)));
      closeSheet();
      toast(k === 'off' ? '수면 타이머를 해제했어요' : `수면 타이머 · ${k === 'track' ? '트랙 끝' : k + '분'}`);
    };
  });
}

/* =========================================================
   북마크 (NIJI VOICE v214 A안)
   ========================================================= */
function segmentById(id) { return store.data.segments.find((g) => g.id === id) || null; }

function trackOfSeg(seg) {
  const w = store.work(seg.workId);
  return (w?.tracks || []).find((x) => x.id === seg.trackId) || null;
}

function bmCardHTML(g) {
  const t = trackOfSeg(g);
  const trackName = t?.name || '트랙';
  const sub = t?.sub ? ` · ${t.sub}` : '';
  const hasQuote = !!(g.quote && g.quote.trim());
  const hasMemo = !!(g.memo && g.memo.trim());
  return `<article class="bm-card" data-act="seg-play" data-id="${g.id}" role="button" tabindex="0">
    <header class="bm-card-head">
      <span class="bm-track">${esc(trackName)}${sub ? `<span style="color:var(--faint);font-weight:520">${esc(sub)}</span>` : ''}</span>
      <span class="bm-private">${icon('lock')}나만 보기</span>
      <span class="bm-time">${esc(fmtStamp(g))}</span>
    </header>
    ${hasQuote ? `<blockquote class="bm-quote">${esc(g.quote)}</blockquote>` : ''}
    ${hasMemo ? `<p class="bm-memo">${esc(g.memo)}</p>` : (!hasQuote ? `<p class="bm-memo" style="color:var(--muted);font-weight:520">메모 없음</p>` : '')}
    <div class="bm-foot">
      <span class="bm-kind ${g.b != null ? 'ab' : ''}">${icon(g.b != null ? 'repeat-one' : 'bookmark')}${g.b != null ? 'A↔B 무한 반복' : '지점으로 이동'}</span>
      <span class="sp"></span>
      <button class="bm-mini" type="button" data-act="seg-edit" data-id="${g.id}" aria-label="메모 수정">${icon('edit')}</button>
      <button class="bm-mini del" type="button" data-act="seg-del" data-id="${g.id}" aria-label="구간 삭제">${icon('trash')}</button>
    </div>
  </article>`;
}

function renderBookmarks() {
  const el = $('#view-bookmarks');
  const segs = store.segments();
  if (!segs.length) {
    el.innerHTML = `
      <div class="empty">
        <div class="e-ico">${icon('bookmark')}</div>
        <h3>저장한 구간이 없어요</h3>
        <p>재생 화면에서 A와 B를 잡고<br><b>구간 저장</b>을 누르면 좋아하는 장면이 여기에 모여요.</p>
        <button class="btn primary" type="button" data-act="go-library">${icon('library')}보관함으로</button>
      </div>`;
    return;
  }
  const groups = new Map();
  for (const g of segs) {
    const key = g.workId || 'unknown';
    if (!groups.has(key)) {
      const work = store.work(key);
      groups.set(key, { workId: key, work, workName: work?.name || '작품', items: [] });
    }
    groups.get(key).items.push(g);
  }
  if (!bmSeeded) {
    for (const key of groups.keys()) bmOpen.add(key);
    bmSeeded = true;
  }
  el.innerHTML = `<div class="bm-wrap">${Array.from(groups.values()).map((grp) => {
    const open = bmOpen.has(grp.workId);
    return `<div class="bm-group ${open ? 'open' : ''}">
      <button class="bm-head" type="button" data-act="bm-toggle" data-id="${esc(grp.workId)}" aria-expanded="${open}">
        ${coverHTML(grp.work || { name: grp.workName })}
        <span class="bm-title"><b>${esc(grp.workName)}</b><small>구간 ${grp.items.length}개</small></span>
        <span class="bm-chev">${icon('chev-down')}</span>
      </button>
      <div class="bm-body">${grp.items.map(bmCardHTML).join('')}</div>
    </div>`;
  }).join('')}</div>`;
  wireImgFallbacks(el);
}

async function playSavedSegment(seg) {
  if (!seg) return;
  let work = store.work(seg.workId);
  if (!work) {
    for (const w of store.works) {
      if ((w.tracks || []).some((t) => t.id === seg.trackId)) { work = w; break; }
    }
  }
  if (!work) { toast('작품 정보를 찾을 수 없어요. 드라이브를 새로고침해 주세요.', { error: true }); return; }
  try { if (!work.scannedAt || !(work.tracks || []).length) await ensureWorkTracks(work); } catch (e) { handleDriveError(e); return; }
  const idx = (work.tracks || []).findIndex((t) => t.id === seg.trackId);
  if (idx < 0) { toast('트랙을 찾을 수 없어요.', { error: true }); return; }
  await playWork(work, idx, { seekTo: seg.a, ab: seg.b != null ? { a: seg.a, b: seg.b } : null });
  if (seg.b == null) player.setAB(seg.a, null);
}

async function deleteSegment(id) {
  const seg = segmentById(id);
  if (!seg) return;
  const memo = (seg.memo || seg.quote || '').trim();
  const ok = await confirmSheet({
    title: '구간을 삭제할까요?',
    message: `${esc(fmtStamp(seg))}${memo ? ' · ' + esc(memo) : ''}`,
    ok: '삭제', danger: true,
  });
  if (!ok) return;
  store.removeSegment(id);
  toast('삭제했어요');
  updatePlayerUI();
  if (view === 'bookmarks') renderView({ refresh: true });
  if (view === 'queue') renderView({ refresh: true });
}

function editSegmentSheet(id) {
  const seg = segmentById(id);
  if (!seg) return;
  const t = trackOfSeg(seg);
  const { el } = openSheet({
    title: '구간 메모',
    desc: `${esc(t?.name || '트랙')} · ${esc(fmtStamp(seg))}`,
    body: `<div class="field"><label for="segQuote">대사 인용</label><textarea class="input" id="segQuote" placeholder="기억하고 싶은 대사를 적어 두세요">${esc(seg.quote || '')}</textarea></div>
      <div class="field"><label for="segMemo">내 메모</label><textarea class="input" id="segMemo" placeholder="그 장면의 느낌이나 메모">${esc(seg.memo || '')}</textarea></div>
      <p class="hint">이 메모는 이 기기에만 저장돼요 · 나만 보기</p>`,
    foot: `<button class="btn ghost" type="button" data-x="cancel">취소</button><button class="btn primary" type="button" data-x="save">저장</button>`,
  });
  el.querySelector('[data-x="cancel"]').onclick = () => closeSheet();
  el.querySelector('[data-x="save"]').onclick = () => {
    store.updateSegment(id, {
      quote: el.querySelector('#segQuote').value.trim(),
      memo: el.querySelector('#segMemo').value.trim(),
    });
    closeSheet();
    toast('메모를 저장했어요');
    updatePlayerUI();
    if (view === 'bookmarks') renderView({ refresh: true });
  };
}

/* =========================================================
   재생목록
   ========================================================= */
function nowCard(cur) {
  return `<div class="now-card">
    ${coverHTML(cur.work)}
    <span class="nc-main"><b>${esc(cur.track.name)}</b><small>${esc(cur.work.name)}</small></span>
    <button class="nc-play" type="button" data-act="toggle-play" aria-label="${player.playing ? '일시정지' : '재생'}">${icon(player.playing ? 'pause' : 'play')}</button>
  </div>`;
}

function renderQueue() {
  const el = $('#view-queue');
  const cur = player?.current;
  const q = player?.queue || [];
  const recent = recentItems();
  if (!cur && !q.length && !recent.length) {
    el.innerHTML = `
      <div class="empty">
        <div class="e-ico">${icon('list')}</div>
        <h3>재생목록이 비어 있어요</h3>
        <p>보관함에서 작품을 열고 트랙을 누르면 바로 재생되고,<br>트랙 옆 + 버튼으로 여기에 담을 수 있어요.</p>
        <button class="btn primary" type="button" data-act="go-library">${icon('library')}보관함으로</button>
      </div>`;
    return;
  }
  let html = '';
  if (cur) {
    html += `<div class="sec-head"><h2>지금 재생</h2><span class="count">${player.index + 1} / ${q.length}</span></div>${nowCard(cur)}`;
  }
  if (q.length) {
    html += `<div class="sec-head"><h2>재생목록</h2><button class="link" type="button" data-act="queue-clear">비우기</button></div>
      <div class="q-list">${q.map((it, i) => `
        <div class="q-row" data-act="queue-jump" data-index="${i}" role="button" tabindex="0">
          <span class="q-idx ${i === player.index ? 'on' : ''}">${i === player.index ? '<span class="q-dot"></span>' : i + 1}</span>
          <span class="q-main"><b>${esc(it.track.name)}</b><small>${esc(it.work.name)}</small></span>
          <span class="q-time">${it.track.duration ? fmtTime(it.track.duration) : ''}</span>
          <button class="q-x" type="button" data-act="queue-remove" data-index="${i}" aria-label="재생목록에서 빼기">${icon('close')}</button>
        </div>`).join('')}</div>`;
  }
  if (recent.length) {
    html += `<div class="sec-head"><h2>최근 들은 작품</h2><button class="link" type="button" data-act="rec-clear">기록 지우기</button></div>
      <div class="q-list">${recent.map(({ work, track }) => {
        const p = store.position(track.id);
        const d = track.duration || p?.d || 0;
        const pct = d ? Math.round(Math.min(1, (p?.t || 0) / d) * 100) : 0;
        return `<button class="q-row" type="button" data-act="resume" data-wid="${work.id}" data-tid="${track.id}">
          <span class="q-idx">${pct ? pct + '%' : '–'}</span>
          <span class="q-main"><b>${esc(track.name)}</b><small>${esc(work.name)} · ${fmtTime(p?.t || 0)}${d ? ' / ' + fmtTime(d) : ''}</small></span>
          <span class="q-time">${d ? fmtTime(Math.max(0, d - (p?.t || 0))) : ''}</span>
        </button>`;
      }).join('')}</div>`;
  }
  el.innerHTML = html;
  wireImgFallbacks(el);
}

/* =========================================================
   설정
   ========================================================= */
function srcItemHTML(s) {
  const works = realStore.worksOf(s.id);
  const needKey = s.kind === 'public' && !s.apiKey;
  const badge = s.kind === 'public'
    ? (needKey ? '<span class="pill warn">API 키 필요</span>' : '<span class="pill">공개 폴더</span>')
    : (s.error ? '<span class="pill warn">확인 필요</span>' : `<span class="pill accent">${esc(s.email || '구글 계정')}</span>`);
  const last = s.lastSync ? `${timeAgo(s.lastSync)} 동기화` : '동기화 전';
  return `<div class="src-item">
    <div class="src-top">
      <span class="src-ico">${icon('drive')}</span>
      <span class="src-main"><b>${esc(s.label)}</b><small>${s.kind === 'public' ? 'API 키 연결' : esc(s.email || '구글 계정')} · ${esc((s.folderId || '').slice(0, 10))}…</small></span>
      ${badge}
    </div>
    <div class="src-sub">
      <span class="stat">작품 <b>${works.length}</b>개 · ${esc(last)}${s.error ? ` · <span style="color:var(--danger)">${esc(String(s.error).slice(0, 48))}</span>` : ''}</span>
      <span class="acts">
        <button class="mini-btn" type="button" data-act="src-refresh" data-id="${s.id}" aria-label="새로고침">${icon('refresh')}</button>
        ${s.kind === 'oauth' ? `<button class="mini-btn" type="button" data-act="src-reconnect" data-id="${s.id}" aria-label="다시 연결">${icon('link')}</button>` : ''}
        ${needKey ? `<button class="mini-btn" type="button" data-act="src-key" data-id="${s.id}" aria-label="API 키 입력">${icon('link')}</button>` : ''}
        <button class="mini-btn" type="button" data-act="src-rename" data-id="${s.id}" aria-label="이름 변경">${icon('edit')}</button>
        <button class="mini-btn" type="button" data-act="src-remove" data-id="${s.id}" aria-label="연결 해제">${icon('trash')}</button>
      </span>
    </div>
  </div>`;
}

function renderSettings() {
  const el = $('#view-settings');
  const s = settings();
  const sources = realStore.sources;
  const kb = Math.max(1, Math.round(realStore.usageBytes() / 1024));
  const srcHTML = sources.length
    ? sources.map(srcItemHTML).join('')
    : `<p class="hint" style="padding:12px 0 12px">아직 연결된 드라이브가 없어요. 아래에서 계정을 연결하거나 공개 폴더를 붙여 보세요.</p>`;

  el.innerHTML = `
    <div class="set-group">
      <h2 class="set-label">드라이브</h2>
      <div class="set-card flush">
        ${srcHTML}
        <div class="add-row">
          <button class="btn primary" type="button" data-act="add-oauth">${icon('plus')}계정 연결</button>
          <button class="btn glass" type="button" data-act="add-public">${icon('link')}공개 폴더 · API 키</button>
        </div>
        <p class="hint" style="padding:2px 0 12px">여러 드라이브를 동시에 연결할 수 있어요. 구글 드라이브는 읽기 전용으로만 접근하고, 폴더 ID와 토큰은 이 기기에만 저장돼요.</p>
      </div>
    </div>

    <div class="set-group">
      <h2 class="set-label">재생</h2>
      <div class="set-card">
        <div class="setrow">
          <div class="sl"><b>건너뛰기 간격</b><small>플레이어의 앞뒤 이동 버튼</small></div>
          <div class="sr"><div class="seg">${[10, 15, 30, 60].map((n) => `<button type="button" data-act="skip" data-v="${n}" class="${Number(s.skipSec) === n ? 'on' : ''}">${n}초</button>`).join('')}</div></div>
        </div>
        <div class="setrow">
          <div class="sl"><b>앨범아트</b><small>끄면 목록과 재생 화면에서 표지를 숨겨요</small></div>
          <div class="sr"><button class="switch ${s.artHidden ? '' : 'on'}" type="button" role="switch" aria-checked="${!s.artHidden}" aria-label="앨범아트 표시" data-act="settings-art"></button></div>
        </div>
      </div>
    </div>

    <div class="set-group">
      <h2 class="set-label">화면</h2>
      <div class="set-card">
        <div class="setrow">
          <div class="sl"><b>테마</b><small>기기 설정을 따라가거나 직접 고릅니다</small></div>
          <div class="sr"><div class="seg">${[['system', '자동'], ['light', '라이트'], ['dark', '다크']].map(([k, l]) => `<button type="button" data-act="theme" data-v="${k}" class="${s.theme === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
        </div>
      </div>
    </div>

    <div class="set-group">
      <h2 class="set-label">오프라인 캐시</h2>
      <div class="set-card">
        <div class="setrow">
          <div class="sl"><b>재생 자동 캐시</b><small id="cacheStat">한 번 들은 트랙을 이 기기에 저장해요</small></div>
          <div class="sr"><button class="btn ghost sm" type="button" data-act="cache-clear">비우기</button></div>
        </div>
      </div>
    </div>

    <div class="set-group">
      <h2 class="set-label">샘플 미리보기</h2>
      <div class="set-card">
        <div class="setrow">
          <div class="sl"><b>샘플 작품으로 둘러보기</b><small>드라이브를 연결하기 전에 앱의 모습을 볼 수 있어요</small></div>
          <div class="sr"><button class="btn ${sampleMode ? 'soft' : 'glass'} sm" type="button" data-act="sample-toggle">${sampleMode ? '끄기' : '체험하기'}</button></div>
        </div>
      </div>
    </div>

    <div class="set-group">
      <h2 class="set-label">백업 · 복원</h2>
      <div class="set-card">
        <div class="setrow">
          <div class="sl"><b>내보내기</b><small>북마크·구간·재생 위치를 JSON으로 (토큰·API 키는 빠져요)</small></div>
          <div class="sr"><button class="btn ghost sm" type="button" data-act="export">${icon('download')}JSON</button></div>
        </div>
        <div class="setrow">
          <div class="sl"><b>불러오기</b><small>백업 파일을 합치거나 덮어쓰기</small></div>
          <div class="sr"><button class="btn ghost sm" type="button" data-act="import">${icon('upload')}가져오기</button></div>
        </div>
      </div>
    </div>

    <div class="set-group">
      <h2 class="set-label">앱</h2>
      <div class="set-card">
        <div class="setrow">
          <div class="sl"><b>외부 링크로 열기</b><small>사파리 같은 브라우저에서 새 창으로 열어요</small></div>
          <div class="sr"><a class="btn ghost sm" href="${esc(safeUrl(appPageUrl()))}" target="_blank" rel="noopener noreferrer" style="text-decoration:none">${icon('external')}열기</a></div>
        </div>
        <div class="setrow">
          <div class="sl"><b>앱 링크 복사</b><small>주소를 복사해 붙여넣어요</small></div>
          <div class="sr"><button class="btn ghost sm" type="button" data-act="copy-link">${icon('copy')}복사</button></div>
        </div>
        <div class="setrow">
          <div class="sl"><b>저장 공간</b><small>이 기기에만 저장돼요 · ${kb}KB</small></div>
          <div class="sr"><button class="btn ghost sm" type="button" data-act="reset" style="color:var(--danger)">초기화</button></div>
        </div>
      </div>
    </div>
    <p class="app-about">TRACK DECK(트랙덱) ${APP_VERSION} · 기록은 서버로 보내지 않아요.<br>구글 드라이브는 읽기 전용으로만 접근해요.</p>`;

  Cache.cacheStats().then((st) => {
    const n = $('#cacheStat');
    if (n) n.textContent = st.count ? `${st.count}개 · ${fmtBytes(st.bytes)} 저장됨` : '한 번 들은 트랙을 이 기기에 저장해요';
  });
}

/* =========================================================
   빠른 검색 (cmdk 스타일)
   ========================================================= */
function segItem(seg) {
  const w = store.work(seg.workId);
  const t = (w?.tracks || []).find((x) => x.id === seg.trackId);
  const title = (seg.memo && seg.memo.trim()) || (seg.quote && seg.quote.trim()) || '메모 없는 구간';
  const sub = [w?.name, t?.name, fmtStamp(seg)].filter(Boolean).join(' · ');
  return { type: 'seg', seg, title, sub };
}

function buildCmdResults(term) {
  const out = [];
  const works = activeWorks();
  const segs = store.segments();
  const match = (s) => String(s || '').toLowerCase().includes(term);
  if (!term) {
    const rw = recentWorks(4);
    if (rw.length) out.push({ label: '최근 들은 작품', items: rw.map((w) => ({ type: 'work', work: w, title: w.name, sub: workMeta(w) })) });
    const rs = segs.slice(0, 3).map(segItem);
    if (rs.length) out.push({ label: '최근 구간', items: rs });
    const rest = works.filter((w) => !rw.some((x) => x.id === w.id)).slice(0, 4);
    if (rest.length) out.push({ label: '작품', items: rest.map((w) => ({ type: 'work', work: w, title: w.name, sub: workMeta(w) })) });
    return out;
  }
  const wItems = works.filter((w) => match(w.name)).slice(0, 6).map((w) => ({ type: 'work', work: w, title: w.name, sub: workMeta(w) }));
  if (wItems.length) out.push({ label: '작품', items: wItems });
  const tItems = [];
  for (const w of works) {
    for (const t of (w.tracks || [])) {
      if (tItems.length >= 8) break;
      if (match(t.name) || match(w.name)) {
        tItems.push({ type: 'track', work: w, track: t, title: t.name, sub: `${w.name}${t.sub ? ' · ' + t.sub : ''}${t.duration ? ' · ' + fmtTime(t.duration) : ''}` });
      }
    }
    if (tItems.length >= 8) break;
  }
  if (tItems.length) out.push({ label: '트랙', items: tItems });
  const sItems = segs.map(segItem).filter((it) => match(it.seg.memo) || match(it.seg.quote) || match(it.title) || match(it.sub)).slice(0, 8);
  if (sItems.length) out.push({ label: '대사 메모', items: sItems });
  return out;
}

function hi(text, term) {
  const s = String(text || '');
  if (!term) return esc(s);
  const i = s.toLowerCase().indexOf(term);
  if (i < 0) return esc(s);
  return esc(s.slice(0, i)) + '<mark>' + esc(s.slice(i, i + term.length)) + '</mark>' + esc(s.slice(i + term.length));
}

function cmdItemHTML(it, idx, term) {
  let ico = '';
  if (it.type === 'work') ico = `<span class="cmd-ico">${coverHTML(it.work)}</span>`;
  else if (it.type === 'track') ico = `<span class="cmd-ico">${icon('headphone')}</span>`;
  else ico = `<span class="cmd-ico">${icon('quote')}</span>`;
  return `<button class="cmd-item ${idx === cmdSel ? 'sel' : ''}" type="button" role="option" aria-selected="${idx === cmdSel}" data-idx="${idx}">
    ${ico}
    <span class="cmd-main"><b>${hi(it.title, term)}</b><small>${hi(it.sub, term)}</small></span>
    <span class="cmd-go">${icon('chev-right')}</span>
  </button>`;
}

function renderCmd() {
  const list = $('#cmdList');
  if (!list) return;
  const term = cmdQuery.trim().toLowerCase();
  const groups = buildCmdResults(term);
  cmdItems = [];
  if (!groups.length) {
    list.innerHTML = `<div class="cmd-empty">${term ? `‘${esc(cmdQuery.trim())}’에 해당하는 결과가 없어요.<br>다른 이름이나 대사로 찾아보세요.` : '작품을 연결하거나 샘플 미리보기를 켜면 여기서 검색할 수 있어요.'}</div>`;
    return;
  }
  let idx = 0;
  let html = '';
  for (const g of groups) {
    html += `<div class="cmd-label">${esc(g.label)}</div>`;
    for (const it of g.items) {
      cmdItems.push(it);
      html += cmdItemHTML(it, idx, term);
      idx += 1;
    }
  }
  list.innerHTML = html;
  cmdSel = Math.max(0, Math.min(cmdSel, cmdItems.length - 1));
  paintCmdSel(false);
}

function paintCmdSel(scroll = true) {
  const list = $('#cmdList');
  if (!list) return;
  $$('.cmd-item', list).forEach((el, i) => {
    const on = i === cmdSel;
    el.classList.toggle('sel', on);
    el.setAttribute('aria-selected', String(on));
  });
  if (scroll) {
    const sel = list.querySelector('.cmd-item.sel');
    if (sel) sel.scrollIntoView({ block: 'nearest' });
  }
}

function moveCmd(dir) {
  if (!cmdItems.length) return;
  cmdSel = (cmdSel + dir + cmdItems.length) % cmdItems.length;
  paintCmdSel(true);
}

function chooseCmd(it) {
  if (!it) return;
  if (it.type === 'work') { closeSearch(); openWorkScreen(it.work.id); }
  else if (it.type === 'track') { closeSearch(); playTrackOnly(it.work, it.track.id); }
  else if (it.type === 'seg') { closeSearch(); playSavedSegment(it.seg); }
}

function openSearch() {
  if (cmdOpen) return;
  cmdOpen = true;
  cmdQuery = '';
  cmdSel = 0;
  const el = $('#cmdk');
  el.hidden = false;
  renderCmd();
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('open')));
  const input = $('#cmdInput');
  input.value = '';
  setTimeout(() => { try { input.focus({ preventScroll: true }); } catch {} }, 60);
}

function closeSearch(fromHistory = false) {
  if (!cmdOpen) return;
  cmdOpen = false;
  const el = $('#cmdk');
  el.classList.remove('open');
  setTimeout(() => { if (!cmdOpen) el.hidden = true; }, 240);
  if (!fromHistory && history.state?.trackdeck === 'search') {
    closingUI = true;
    try { history.back(); } catch {}
  }
}

/* =========================================================
   드라이브 읽기 (실제 저장소 realStore 사용)
   ========================================================= */
async function scanSource(source, { force = false } = {}) {
  if (!source || scanning.has(source.id)) return;
  scanning.add(source.id);
  renderTopbar();
  if (view === 'settings') renderSettings();
  try {
    const children = await drive.listFolder(source, source.folderId);
    // v2.4: 폴더를 가리키는 바로가기도 작품 폴더로 취급한다.
    //   - 표시 이름은 바로가기 자신의 이름(f.name)
    //   - 작품 ID·folderId 는 실제 대상 폴더(resolveFolderId → targetId) — 같은 작품이 여러 경로로 겹쳐도 하나로 모인다
    const seenFolders = new Set();
    const folders = [];
    for (const f of children.filter(isFolder).sort((a, b) => nat(a.name, b.name))) {
      const id = resolveFolderId(f);
      if (!id || seenFolders.has(id)) continue;
      seenFolders.add(id);
      folders.push({ f, id });
    }
    const keep = new Set();
    folders.forEach(({ f, id }, i) => {
      const prev = realStore.work(id);
      realStore.upsertWork({
        id,
        sourceId: source.id,
        name: (f.name || '').trim(),
        folderId: id,
        order: i,
        coverId: prev?.coverId || null,
        coverThumb: prev?.coverThumb || null,
        tracks: prev?.tracks || [],
        scannedAt: force ? 0 : (prev?.scannedAt || 0),
      });
      keep.add(id);
    });
    realStore.pruneWorks(source.id, keep);
    realStore.updateSource(source.id, { lastSync: Date.now(), error: '' });
    realStore.save();
    clearCoverFailures(source.id);
    scheduleRefresh();
    scanWorksInBackground(realStore.worksOf(source.id), { force }).catch(() => {});
  } catch (e) {
    realStore.updateSource(source.id, { error: e.message || '연결 오류' });
    realStore.save();
    handleDriveError(e);
    scheduleRefresh();
  } finally {
    scanning.delete(source.id);
    renderTopbar();
    scheduleRefresh();
    if (view === 'settings') renderSettings();
  }
}

async function scanWorksInBackground(works, { force = false } = {}) {
  const todo = works.filter((w) => force || !w.scannedAt);
  let i = 0;
  let stop = false;
  const worker = async () => {
    while (i < todo.length && !stop) {
      const w = todo[i++];
      try {
        await ensureWorkTracks(w, { force });
        scheduleRefresh();
      } catch (e) {
        if (e instanceof NeedsAuth) { stop = true; handleDriveError(e); break; }
        console.warn('work scan failed', w?.name, e);
      }
    }
  };
  await Promise.all([worker(), worker()]);
  scheduleRefresh();
}

function ensureWorkTracks(work, { force = false } = {}) {
  if (!work) return Promise.resolve(null);
  if (work.scannedAt && !force) return Promise.resolve(work);
  if (workPromises.has(work.id)) return workPromises.get(work.id);
  const p = scanWork(work, { force }).finally(() => workPromises.delete(work.id));
  workPromises.set(work.id, p);
  return p;
}

async function scanWork(work, { force = false } = {}) {
  if (!work) return null;
  if (work.scannedAt && !force) return work;
  const source = realStore.source(work.sourceId);
  if (!source) throw new DriveError('드라이브 연결이 없어요.');
  const prevDur = new Map((work.tracks || []).map((t) => [t.id, t.duration]));

  // v2.4: 하위 폴더·파일 바로가기를 따라가며 재귀 탐색한다.
  //   순환 바로가기(A→B→A)와 같은 파일의 중복은 drive.collectMedia 의 visited·seenFiles 가 막는다
  const media = await drive.collectMedia(source, work.folderId);

  const pick = (f, sub) => ({
    id: f.id,
    name: prettyName(f.name),
    sub: sub || null,
    size: Number(f.size) || 0,
    duration: prevDur.get(f.id) || 0,
  });

  // 그룹(하위 폴더) 순서: 본편(하위 폴더 없음) → 하위 폴더 이름 자연 정렬, 그룹 안은 파일 이름 자연 정렬
  const groups = new Map();
  for (const { file, sub } of media.tracks) {
    const key = sub || '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(file);
  }
  const keys = Array.from(groups.keys()).sort((a, b) => {
    if (a === b) return 0;
    if (!a) return -1;
    if (!b) return 1;
    return nat(a, b);
  });
  const tracks = [];
  for (const key of keys) {
    groups.get(key).sort((a, b) => nat(a.name, b.name)).forEach((f) => tracks.push(pick(f, key || null)));
  }

  const coverFile = (media.images.find((im) => !im.sub) || media.images[0])?.file || null;
  const coverId = coverFile?.id || null;
  const coverThumb = hiResThumb(coverFile?.thumbnailLink) || null;

  realStore.updateWork(work.id, {
    tracks, scannedAt: Date.now(), folderCount: media.folderCount, coverId, coverThumb,
  });
  realStore.save();
  return realStore.work(work.id);
}

function handleDriveError(e) {
  if (e instanceof NeedsAuth) { toast(e.message || '다시 연결해 주세요.', { error: true, ms: 3200 }); return; }
  if (e instanceof DriveError) { toast(e.message, { error: true, ms: 3200 }); return; }
  console.warn(e);
  toast('드라이브를 읽지 못했어요. 잠시 후 다시 시도해 주세요.', { error: true });
}

/* ---------- 드라이브 연결 ---------- */
function addSourceSheet(prefill = {}) {
  const hasKey = !!prefill.apiKey;
  const editId = prefill.editId || '';
  let kind = prefill.kind || (hasKey ? 'public' : 'oauth');
  // v2.5: 이미 유효한 토큰이 있는 계정이 있으면 로그인 창 없이 그 계정으로 폴더만 추가한다
  const reuse = editId ? null : drive.reusableAccount();
  const { el } = openSheet({
    title: editId ? 'API 키 입력' : '드라이브 연결',
    desc: editId
      ? '백업에서 복원한 공개 폴더예요. 읽으려면 Google API 키를 다시 넣어 주세요.'
      : '오디오 드라마가 든 구글 드라이브 폴더를 연결해요. 폴더 링크를 그대로 붙여넣어도 돼요.',
    body: `
      ${editId ? '' : `<div class="seg-tabs" id="kindTabs" style="margin-bottom:14px">
        <button type="button" data-kind="oauth" class="${kind === 'oauth' ? 'on' : ''}">내 Google 계정</button>
        <button type="button" data-kind="public" class="${kind === 'public' ? 'on' : ''}">공개 폴더 · API 키</button>
      </div>`}
      <div class="field">
        <label for="srcLabel">이름</label>
        <input class="input" id="srcLabel" placeholder="예: 01. 드씨" value="${esc(prefill.label || '')}" />
      </div>
      <div class="field">
        <label for="srcFolder">폴더 링크 또는 ID</label>
        <input class="input" id="srcFolder" placeholder="https://drive.google.com/drive/folders/…" value="${esc(prefill.folderId || '')}" autocapitalize="off" spellcheck="false" ${editId ? 'readonly' : ''} />
      </div>
      <div class="field" id="keyField" ${kind === 'public' ? '' : 'hidden'}>
        <label for="srcKey">Google API 키</label>
        <input class="input" id="srcKey" placeholder="AIza…" value="${esc(prefill.apiKey || '')}" autocomplete="off" spellcheck="false" />
        <p class="hint">링크 공유된 폴더를 로그인 없이 읽을 때 써요. Google Cloud 콘솔에서 Drive API 키를 만들 수 있어요.</p>
      </div>
      <p class="hint" id="connHint">${kind === 'public' ? '공개 링크로 공유된 폴더만 읽을 수 있어요.' : '계정 연결은 읽기 전용(drive.readonly) 권한만 요청해요.'}</p>
      <button class="alt-account" type="button" id="altAccountBtn" hidden>다른 구글 계정으로 연결</button>
    `,
    foot: `<button class="btn ghost" type="button" data-x="cancel">취소</button><button class="btn primary" type="button" data-x="add">${editId ? '저장' : '연결하기'}</button>`,
  });

  const labelEl = el.querySelector('#srcLabel');
  const folderEl = el.querySelector('#srcFolder');
  const keyEl = el.querySelector('#srcKey');
  const keyField = el.querySelector('#keyField');
  const hint = el.querySelector('#connHint');
  const tabs = el.querySelectorAll('[data-kind]');
  const addBtn = el.querySelector('[data-x="add"]');
  const altBtn = el.querySelector('#altAccountBtn');
  let adding = false;

  const syncKind = () => {
    keyField.hidden = kind !== 'public';
    const canReuse = kind === 'oauth' && !!reuse && drive.isConnected(realStore.source(reuse.id));
    if (kind === 'oauth' && canReuse) {
      addBtn.innerHTML = `${icon('check')}<span class="reuse-label"><span>연결된 계정으로 바로 추가</span><small>(${esc(reuse.email)})</small></span>`;
      addBtn.classList.add('reuse-wide');
      altBtn.hidden = false;
      hint.textContent = '이미 연결된 Google 계정을 그대로 써서 로그인 창 없이 폴더만 추가해요.';
    } else {
      addBtn.textContent = editId ? '저장' : '연결하기';
      addBtn.classList.remove('reuse-wide');
      altBtn.hidden = true;
      hint.textContent = kind === 'public'
        ? '공개 링크로 공유된 폴더만 읽을 수 있어요.'
        : '계정 연결은 읽기 전용(drive.readonly) 권한만 요청해요.';
    }
  };
  syncKind();
  tabs.forEach((b) => {
    b.onclick = () => {
      kind = b.dataset.kind;
      tabs.forEach((x) => x.classList.toggle('on', x === b));
      syncKind();
    };
  });

  const runAdd = async ({ freshAccount = false } = {}) => {
    if (adding) return;
    const folderId = extractFolderId(folderEl.value);
    const label = labelEl.value.trim();
    const apiKey = keyEl.value.trim();
    if (!folderId) { toast('폴더 링크나 ID를 확인해 주세요.', { error: true }); folderEl.focus(); return; }
    if (kind === 'public' && !apiKey) { toast('API 키를 입력해 주세요.', { error: true }); keyEl.focus(); return; }
    if (editId) {
      setBusy(addBtn, true, '키 확인 중…');
      const existing = realStore.source(editId);
      if (!existing) { setBusy(addBtn, false); toast('연결 정보를 찾지 못했어요.', { error: true }); return; }
      try {
        const probe = { id: editId, kind: 'public', apiKey, folderId: existing.folderId };
        await drive.listFolder(probe, existing.folderId);
        realStore.updateSource(editId, { apiKey, label: label || existing.label, error: '' });
        clearCoverFailures(editId);
        closeSheet();
        toast('키를 저장했어요. 작품을 읽어 오는 중…');
        scanSource(realStore.source(editId), { force: true });
      } catch (err) {
        handleDriveError(err);
        setBusy(addBtn, false);
      }
      return;
    }
    if (realStore.sources.some((s) => s.folderId === folderId)) {
      toast('이미 연결된 폴더예요.');
      closeSheet();
      return;
    }
    // 이미 연결된 계정 재사용 — freshAccount('다른 구글 계정으로 연결')가 아니면 팝업 없이 그대로 쓴다
    const fresh = reuse && !freshAccount ? realStore.source(reuse.id) : null;
    const useReuse = kind === 'oauth' && !!fresh && drive.isConnected(fresh);
    const account = useReuse ? drive.reuseAccount(fresh) : null;
    adding = true;
    altBtn.disabled = true;
    setBusy(addBtn, true, useReuse || kind === 'public' ? '폴더 확인 중…' : '계정 확인 중…');
    try {
      await connectSource({ kind, label, folderId, apiKey, account });
      closeSheet();
      if (sampleMode) { sampleMode = false; store = realStore; flowIndex = 0; bmSeeded = false; bmOpen.clear(); }
      setView('library');
      toast(useReuse ? `연결된 계정(${account.email})으로 추가했어요. 작품을 읽어 오는 중…` : '연결했어요. 작품을 읽어 오는 중…');
    } catch (e) {
      handleDriveError(e);
      setBusy(addBtn, false);
      adding = false;
      altBtn.disabled = false;
      return;
    }
  };

  el.querySelector('[data-x="cancel"]').onclick = () => closeSheet();
  addBtn.onclick = () => runAdd();
  altBtn.onclick = () => runAdd({ freshAccount: true });
  if (prefill.auto) setTimeout(() => { if (!folderEl.value) folderEl.focus(); }, 120);
}

async function connectSource({ kind, label, folderId, apiKey, account = null }) {
  if (kind === 'public') {
    const tmp = { id: 'tmp_' + Date.now(), kind: 'public', apiKey, folderId };
    const children = await drive.listFolder(tmp, folderId);
    if (!children.length) throw new DriveError('폴더가 비어 있어요. 폴더 ID를 확인해 주세요.');
    const source = realStore.addSource({ kind: 'public', label: label || '공개 폴더', folderId, apiKey });
    await scanSource(source);
    return source;
  }
  // account 가 있으면(이미 연결된 계정) 로그인 창 없이 그 토큰·이메일을 그대로 재사용한다 (v2.5)
  const acct = account || await drive.connectAccount();
  const source = realStore.addSource({
    kind: 'oauth', label: label || '내 드라이브', folderId,
    token: acct.token, expiresAt: acct.expiresAt, email: acct.email, name: acct.name,
  });
  try {
    const children = await drive.listFolder(source, folderId);
    if (!children.length) {
      throw new DriveError(account
        ? '폴더가 비어 있어요 — 다른 계정 권한일 수 있어요. ‘다른 구글 계정으로 연결’로 다시 시도해 보세요.'
        : '폴더가 비어 있어요. 이 폴더는 다른 계정 권한일 수 있어요 — ‘다른 구글 계정으로 연결’로 다시 시도해 보세요.', 400);
    }
  } catch (e) {
    realStore.removeSource(source.id);
    throw e;
  }
  drive.pushToken(source);
  await scanSource(source);
  return source;
}

function openWorkMenu() {
  const work = store.work(workOpen);
  if (!work) return;
  const source = store.source(work.sourceId);
  const isSample = source?.kind === 'sample';
  const { el } = openSheet({
    title: work.name,
    body: `<div class="optlist">
      <button type="button" class="opt" data-m="rename">${icon('edit')} 작품 이름 바꾸기</button>
      ${!isSample ? `<button type="button" class="opt" data-m="rescan">${icon('refresh')} 폴더 새로 읽기</button>` : ''}
      ${source && source.kind !== 'sample' ? `<button type="button" class="opt" data-m="drive">${icon('drive')} 드라이브에서 열기</button>` : ''}
    </div>`,
  });
  const rescan = el.querySelector('[data-m="rescan"]');
  if (rescan) rescan.onclick = async () => {
    closeSheet();
    try { await scanWork(work, { force: true }); clearCoverFailures(work.sourceId); toast('새로 읽었어요'); } catch (e) { handleDriveError(e); }
    if (workOpen) renderWorkPage();
    renderView({ refresh: true });
  };
  const driveBtn = el.querySelector('[data-m="drive"]');
  if (driveBtn) driveBtn.onclick = () => {
    closeSheet();
    if (!/^[A-Za-z0-9_-]{6,300}$/.test(String(work.folderId || ''))) { toast('폴더 주소를 찾지 못했어요.', { error: true }); return; }
    window.open(`https://drive.google.com/drive/folders/${encodeURIComponent(work.folderId)}`, '_blank', 'noopener');
  };
  el.querySelector('[data-m="rename"]').onclick = async () => {
    closeSheet();
    const name = await promptSheet({ title: '작품 이름', label: '이름', value: work.name, ok: '저장' });
    if (name) { store.updateWork(work.id, { name }); store.save(); if (workOpen) renderWorkPage(); renderView({ refresh: true }); }
  };
}

/* =========================================================
   설정 동작 · 백업
   ========================================================= */
function appPageUrl() { return location.origin + location.pathname; }

async function copyAppLink() {
  const url = appPageUrl();
  let ok = false;
  try { if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(url); ok = true; } } catch {}
  if (!ok) {
    try {
      const ta = document.createElement('textarea');
      ta.value = url;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
      document.body.appendChild(ta);
      ta.select(); ta.setSelectionRange(0, url.length);
      ok = document.execCommand('copy');
      ta.remove();
    } catch { ok = false; }
  }
  toast(ok ? '앱 링크를 복사했어요' : '복사하지 못했어요. 주소를 길게 눌러 복사해 주세요.', { error: !ok });
}

function exportBackup() {
  const data = realStore.exportObject();
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  download(`trackdeck-backup-${stamp}.json`, JSON.stringify(data, null, 2));
  toast('백업 파일을 내려받았어요');
}

async function importBackup() {
  const file = await pickFile('application/json,.json');
  if (!file) return;
  let obj = null;
  try { obj = JSON.parse(await file.text()); } catch { toast('JSON 파일을 읽지 못했어요.', { error: true }); return; }
  const { el } = openSheet({
    title: '백업 불러오기',
    desc: `‘${esc(file.name)}’<br>기존 기록과 합치거나, 덮어쓸 수 있어요.`,
    body: `<div class="optlist">
        <button type="button" class="opt" data-mode="merge">합치기<span class="sub">지금 기록에 백업 내용을 더해요</span></button>
        <button type="button" class="opt" data-mode="replace">덮어쓰기<span class="sub">지금 기록을 지우고 백업으로 바꿔요</span></button>
      </div>`,
    foot: `<button class="btn ghost" type="button" data-x="cancel">취소</button>`,
  });
  el.querySelector('[data-x="cancel"]').onclick = () => closeSheet();
  el.querySelectorAll('[data-mode]').forEach((b) => {
    b.onclick = () => {
      try {
        const summary = realStore.importObject(obj, { merge: b.dataset.mode === 'merge' });
        applyTheme();
        applyArt();
        closeSheet();
        if (sampleMode) { sampleMode = false; store = realStore; }
        bmSeeded = false; bmOpen.clear();
        setView('library');
        toast(summary.dropped
          ? `백업을 불러왔어요 (손상된 항목 ${summary.dropped}개는 건넜어요). 드라이브를 다시 연결해 주세요.`
          : '백업을 불러왔어요. 드라이브를 다시 연결해 주세요.');
        drive.restoreTokens();
        dropCoverCache();
        autoSync();
      } catch (e) {
        toast(e.message || '불러오지 못했어요.', { error: true });
      }
    };
  });
}

async function resetAll() {
  const ok = await confirmSheet({
    title: '모든 기록을 지울까요?',
    message: '북마크·구간·재생 위치·드라이브 연결이 이 기기에서 사라져요. 되돌릴 수 없어요.',
    ok: '초기화', danger: true,
  });
  if (!ok) return;
  realStore.reset();
  closeSheet();
  dropCoverCache();
  Cache.coverClear();
  sampleMode = false; store = realStore; flowIndex = 0; bmSeeded = false; bmOpen.clear();
  if (player) player.clearQueue();
  applyTheme();
  applyArt();
  setView('library');
  toast('초기화했어요');
}

/* =========================================================
   이벤트
   ========================================================= */
function bindGlobal() {
  $$('.tab').forEach((b) => { b.onclick = () => setView(b.dataset.tab); });

  /* 미니 플레이어 */
  const mini = $('#mini');
  mini.addEventListener('click', (e) => {
    if (e.target.closest('#miniPlay')) return;
    openPlayer();
  });
  $('#miniPlay').addEventListener('click', (e) => { e.stopPropagation(); if (player) player.toggle(); });
  mini.addEventListener('keydown', (e) => {
    if (e.target.closest('#miniPlay')) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPlayer(); }
  });

  /* 성우 검색 입력 (v2.5) */
  document.addEventListener('input', (e) => {
    if (!e.target || e.target.id !== 'castSearch') return;
    castQuery = e.target.value;
    const x = document.querySelector('.cast-search-x');
    if (x) x.hidden = !castQuery;
    drawCastList();
  });

  /* 빠른 검색 입력 */
  const cmdInput = $('#cmdInput');
  cmdInput.addEventListener('input', () => { cmdQuery = cmdInput.value; cmdSel = 0; renderCmd(); });
  cmdInput.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); moveCmd(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); moveCmd(-1); }
    else if (e.key === 'Enter') { e.preventDefault(); chooseCmd(cmdItems[cmdSel]); }
  });
  $('#cmdList').addEventListener('mousemove', (e) => {
    const it = e.target.closest('.cmd-item');
    if (!it) return;
    const i = Number(it.dataset.idx);
    if (Number.isFinite(i) && i !== cmdSel) { cmdSel = i; paintCmdSel(false); }
  });
  $('#cmdkScrim').onclick = () => closeSearch();

  document.addEventListener('click', async (e) => {
    const cmd = e.target.closest('.cmd-item[data-idx]');
    if (cmd) { chooseCmd(cmdItems[Number(cmd.dataset.idx)]); return; }
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const act = t.dataset.act;
    const id = t.dataset.id;

    if (act === 'seg-play') {
      const seg = segmentById(id);
      if (seg) playSavedSegment(seg);
      return;
    }

    switch (act) {
      case 'search': openSearch(); break;
      case 'viewmode': {
        setSetting('viewMode', t.dataset.mode === 'grid' ? 'grid' : 'flow');
        renderView({ refresh: true });
        break;
      }
      case 'sample-on': enableSample(); break;
      case 'sample-off': disableSample(); break;
      case 'sample-toggle': if (sampleMode) disableSample(); else enableSample(); if (view === 'settings') renderSettings(); break;
      case 'connect-jjoo': addSourceSheet({ kind: 'oauth', label: '01. 드씨', auto: true }); break;
      case 'add-oauth': addSourceSheet({ kind: 'oauth' }); break;
      case 'add-public': addSourceSheet({ kind: 'public' }); break;
      case 'go-library': setView('library'); break;
      case 'filter': filterSource = id; flowIndex = 0; renderView({ refresh: true }); break;

      case 'flow-card': {
        if (Date.now() < flowClickSuppressUntil) { flowClickSuppressUntil = 0; break; }
        const i = Number(t.dataset.i);
        if (i === flowIndex) { const w = flowItems[flowIndex]; if (w) openWorkScreen(w.id); }
        else setFlow(i);
        break;
      }
      case 'flow-play': { const w = flowItems[flowIndex]; if (w) resumeWork(w); break; }
      case 'flow-open': { const w = flowItems[flowIndex]; if (w) openWorkScreen(w.id); break; }

      case 'open-work': openWorkScreen(id); break;
      case 'cast-open': openCastByName(t.dataset.name); break;
      case 'cast-back': castSel = ''; castQuery = ''; renderView(); window.scrollTo(0, 0); break;
      case 'cast-clear': {
        castQuery = '';
        renderCast();
        const inp = $('#castSearch');
        if (inp) inp.focus();
        break;
      }
      case 'cast-edit': e.stopPropagation(); openCastEditSheet(id); break;
      case 'close-work': closeWorkScreen(); break;
      case 'work-more': openWorkMenu(); break;
      case 'work-play': { const work = store.work(workOpen); if (work) resumeWork(work); break; }
      case 'work-queue-all': { const work = store.work(workOpen); if (work) enqueueWork(work); break; }
      case 'row-play': { const work = store.work(id); if (work) resumeWork(work); break; }
      case 'play-track': {
        const work = store.work(t.dataset.wi);
        if (work) playTrackOnly(work, t.dataset.ti);
        break;
      }
      case 'queue-add': {
        const work = store.work(t.dataset.wi);
        if (work) enqueueTrack(work, t.dataset.ti);
        break;
      }

      case 'bm-toggle': {
        if (bmOpen.has(id)) bmOpen.delete(id); else bmOpen.add(id);
        renderView({ refresh: true });
        break;
      }
      case 'seg-del': {
        e.stopPropagation();
        deleteSegment(id);
        break;
      }
      case 'seg-edit': {
        e.stopPropagation();
        editSegmentSheet(id);
        break;
      }

      case 'queue-jump': {
        const i = Number(t.dataset.index);
        if (player && player.queue[i]) {
          player.index = i;
          player.loadQueue(player.queue.slice(), i, { autoplay: true });
          updatePlayerUI(); updateMini(); openPlayer();
        }
        break;
      }
      case 'queue-remove': {
        const i = Number(t.dataset.index);
        player.removeFromQueue(i);
        renderView({ refresh: true });
        break;
      }
      case 'queue-clear': {
        const ok = await confirmSheet({ title: '재생목록을 비울까요?', message: '지금 재생 중인 트랙도 멈춰요. 저장한 구간과 재생 위치는 그대로예요.', ok: '비우기', danger: true });
        if (ok) { player.clearQueue(); renderView({ refresh: true }); updateMini(); }
        break;
      }
      case 'toggle-play': if (player) player.toggle(); renderView({ refresh: true }); break;
      case 'rec-clear': {
        const ok = await confirmSheet({ title: '최근 재생 기록을 지울까요?', message: '재생 위치는 그대로 남아 있어요.', ok: '지우기', danger: true });
        if (ok) { store.clearRecent(); renderView({ refresh: true }); }
        break;
      }
      case 'resume': {
        const work = store.work(t.dataset.wid);
        if (!work) break;
        const idx = (work.tracks || []).findIndex((x) => x.id === t.dataset.tid);
        playWork(work, idx >= 0 ? idx : 0);
        break;
      }

      case 'src-refresh': {
        const s = realStore.source(id);
        if (s) scanSource(s, { force: true });
        break;
      }
      case 'src-reconnect': {
        const s = realStore.source(id);
        if (!s) break;
        try {
          await drive.reconnect(s.id);
          toast('다시 연결했어요.');
          scanSource(realStore.source(id), { force: false });
        } catch (err) { handleDriveError(err); }
        break;
      }
      case 'src-key': {
        const s = realStore.source(id);
        if (s) addSourceSheet({ kind: 'public', label: s.label, folderId: s.folderId, editId: s.id });
        break;
      }
      case 'src-rename': {
        const s = realStore.source(id);
        if (!s) break;
        const name = await promptSheet({ title: '이름 변경', label: '드라이브 이름', value: s.label, ok: '저장' });
        if (name) { realStore.updateSource(id, { label: name }); scanSource(realStore.source(id)); renderView({ refresh: true }); }
        break;
      }
      case 'src-remove': {
        const s = realStore.source(id);
        if (!s) break;
        const ok = await confirmSheet({
          title: '연결을 해제할까요?',
          message: `‘${esc(s.label)}’의 작품 목록이 사라져요. 북마크는 남아요.`,
          ok: '해제', danger: true,
        });
        if (!ok) break;
        drive.disconnectAccount(id);
        dropCoverCache(id);
        realStore.removeSource(id);
        renderView({ refresh: true });
        toast('연결을 해제했어요');
        break;
      }

      case 'settings-art': toggleArt(); if (view === 'settings') renderSettings(); break;
      case 'theme': {
        setSetting('theme', t.dataset.v);
        applyTheme();
        renderSettings();
        break;
      }
      case 'skip': {
        setSetting('skipSec', Number(t.dataset.v));
        updatePlayerUI();
        renderSettings();
        toast(`건너뛰기를 ${t.dataset.v}초로 바꿨어요`);
        break;
      }
      case 'cache-clear': {
        const ok = await confirmSheet({ title: '재생 캐시를 비울까요?', message: '이 기기에 저장된 오프라인 재생용 트랙이 지워져요. 북마크와 재생 위치는 그대로예요.', ok: '비우기', danger: true });
        if (!ok) break;
        await Cache.cacheClear();
        toast('재생 캐시를 비웠어요');
        renderSettings();
        break;
      }
      case 'export': exportBackup(); break;
      case 'import': importBackup(); break;
      case 'reset': resetAll(); break;
      case 'copy-link': copyAppLink(); break;
      default: break;
    }
  });

  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (cmdOpen) closeSearch(); else openSearch();
      return;
    }
    if (e.key === 'Escape' && cmdOpen) { closeSearch(); return; }
    if (e.key === '/' && !cmdOpen && !/^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName || '')) {
      e.preventDefault();
      openSearch();
      return;
    }
    if (e.key === 'Enter') {
      const row = document.activeElement?.closest?.('[data-act]');
      if (row && row.tagName !== 'BUTTON' && row.tagName !== 'A') {
        e.preventDefault();
        row.click();
      }
    }
  });
}

/* =========================================================
   ?add= 링크
   ========================================================= */
function handleQuery() {
  let p = null;
  try { p = new URLSearchParams(location.search); } catch { return; }
  const raw = p.get('add');
  if (!raw) return;
  const folderId = extractFolderId(raw);
  const label = p.get('name') || '';
  const apiKey = p.get('key') || '';
  if (folderId) {
    const existing = realStore.sources.find((s) => s.folderId === folderId);
    if (existing) {
      setView('settings');
      toast('이미 연결된 폴더예요.');
    } else {
      addSourceSheet({ folderId, label, apiKey, kind: apiKey ? 'public' : 'oauth', auto: true });
    }
  }
  try { history.replaceState(null, '', BASE); } catch {}
}

/* =========================================================
   시작
   ========================================================= */
boot();

// 디버그·QA용 전역 핸들 — 기존 QA 스크립트(window.DRAMA)와의 호환을 위해 이름을 유지한다
window.DRAMA = {
  version: APP_VERSION,
  store: realStore,
  get activeStore() { return store; },
  get sampleMode() { return sampleMode; },
  drive,
  get player() { return player; },
  Cache,
  U,
  enableSample, disableSample, setView, renderView, openSearch, closeSearch,
  openWorkScreen, closeWorkScreen, openPlayer, closePlayer,
  playWork, playTrackOnly, playSavedSegment, quickSaveSegment, setFlow,
  // v2.5 성우별 보기 — QA·디버그용
  cast: {
    get loaded() { return castLoaded; },
    get failed() { return castLoadFailed; },
    get selected() { return castSel; },
    get query() { return castQuery; },
    norm: castNorm,
    entryFor: castEntryFor,
    makerOf,
    castOfWork,
    aggregate: buildCastAggregate,
    open: openCastByName,
    back() { castSel = ''; castQuery = ''; renderView(); },
    setQuery(q) { castQuery = q; drawCastList(); },
    reload: loadCastData,
  },
  get view() { return view; },
  get flowIndex() { return flowIndex; },
  ID3: { parseId3Header, parseId3Cover, ID3_RANGE_BYTES, ID3_MAX_TAG_BYTES },
  get apicState() {
    return {
      urls: Array.from(apicUrls.keys()),
      none: Array.from(apicNone),
      failed: Array.from(apicFailed),
      pending: Array.from(apicPending.keys()),
      running: coverRunning,
    };
  },
  BASE, DEFAULT_CLIENT_ID,
};

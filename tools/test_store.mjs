#!/usr/bin/env node
/**
 * TRACK DECK(구 DRAMA BOX) 저장소 검사 — 백업 export/import 의 비밀값 제외·스키마 검증·프로토타입 오염 차단.
 *
 *   node tools/test_store.mjs
 *
 * store.js 는 브라우저 모듈이라 localStorage 만 흉내 내어 그대로 불러온다.
 */
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

/* ---------- localStorage 흉내 ---------- */
const mem = new Map();
let failWrite = false;
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => {
    if (failWrite) { const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; }
    mem.set(k, String(v));
  },
  removeItem: (k) => mem.delete(k),
  key: (i) => Array.from(mem.keys())[i] ?? null,
  get length() { return mem.size; },
};

const src = await readFile(new URL('../js/store.js', import.meta.url), 'utf8');
const mod = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
const { Store, KEY } = mod;

const results = [];
const test = (name, fn) => {
  try { fn(); results.push(['ok', name]); }
  catch (e) { results.push(['FAIL', name + ' — ' + (e?.message || e)]); }
};

function freshStore() {
  mem.clear();
  return new Store();
}

/* ---------- 1. export 에서 비밀값 제외 ---------- */
test('export 는 token·apiKey·expiresAt 을 담지 않는다', () => {
  const store = freshStore();
  store.addSource({ kind: 'public', label: '공개', folderId: '1AbCdEfGhIjKlMnOpQrStUvWxYz', apiKey: 'AIzaSECRET' });
  store.addSource({ kind: 'oauth', label: '내 드라이브', folderId: '1ZzYyXxWwVvUuTtSsRrQqPpOoNn', token: 'ya29.SECRET', expiresAt: 123 });
  const exported = store.exportObject();
  assert.equal(exported.app, 'TRACK DECK');
  const dump = JSON.stringify(exported);
  assert.ok(!dump.includes('AIzaSECRET'), 'apiKey 가 백업에 들어 있다');
  assert.ok(!dump.includes('ya29.SECRET'), 'token 이 백업에 들어 있다');
  assert.ok(!dump.includes('expiresAt'), 'expiresAt 이 백업에 들어 있다');
});

/* ---------- 2. 정상 백업 왕복 ---------- */
test('정상 백업은 합치기·덮어쓰기 모두 복원된다', () => {
  const a = freshStore();
  const src1 = a.addSource({ kind: 'oauth', label: '드라이브', folderId: '1AbCdEfGhIjKlMnOpQrStUvWxYz', email: 'x@y.z' });
  a.upsertWork({ id: '1WorkFolderId000000000000000', sourceId: src1.id, name: '유실', tracks: [{ id: '1TrackFile000000000000000', name: '01화', sub: null, size: 100, duration: 600 }] });
  a.setPosition('1TrackFile000000000000000', 42, 600);
  a.addSegment({ workId: '1WorkFolderId000000000000000', trackId: '1TrackFile000000000000000', a: 10, b: 20, memo: '명장면' });
  a.bumpRecent('1WorkFolderId000000000000000', '1TrackFile000000000000000');
  a.setSetting('theme', 'dark');
  a.save();
  const backup = JSON.parse(JSON.stringify(a.exportObject()));

  const b = freshStore();
  const summary = b.importObject(backup, { merge: false });
  assert.equal(summary.sources, 1);
  assert.equal(summary.works, 1);
  assert.equal(summary.segments, 1);
  assert.equal(b.sources[0].label, '드라이브');
  assert.equal(b.sources[0].token, '', '복원된 연결에 토큰이 남았다');
  assert.equal(b.settings.theme, 'dark');
  assert.equal(b.position('1TrackFile000000000000000').t, 42);
  assert.equal(b.segments()[0].memo, '명장면');
  assert.equal(JSON.parse(localStorage.getItem(KEY)).works['1WorkFolderId000000000000000'].name, '유실');
});

test('합치기는 기존 기록을 지우지 않는다', () => {
  const store = freshStore();
  store.addSegment({ id: 'seg_keep', workId: 'w1', trackId: 't1', a: 1 });
  store.importObject({
    app: 'DRAMA BOX',
    segments: [{ id: 'seg_new', workId: 'w2', trackId: 't2', a: 5 }],
  }, { merge: true });
  const ids = store.segments().map((g) => g.id).sort();
  assert.deepEqual(ids, ['seg_keep', 'seg_new']);
});

test('새 이름과 이전 이름(DRAMA BOX) 백업을 모두 받아들인다', () => {
  const store = freshStore();
  const legacy = store.importObject({ app: 'DRAMA BOX', segments: [{ id: 'seg_old', workId: 'w1', trackId: 't1', a: 1 }] }, { merge: true });
  assert.equal(legacy.segments, 1);
  const fresh = store.importObject({ app: 'TRACK DECK', segments: [{ id: 'seg_new', workId: 'w2', trackId: 't2', a: 2 }] }, { merge: true });
  assert.equal(fresh.segments, 1);
  assert.deepEqual(store.segments().map((g) => g.id).sort(), ['seg_new', 'seg_old']);
});

/* ---------- 3. 손상된 백업 거부 ---------- */
test('다른 앱 파일을 거부한다', () => {
  const store = freshStore();
  assert.throws(() => store.importObject({ app: 'NIJI VOICE', files: [] }), /TRACK DECK 백업 파일이 아니에요/);
});

test('백업이 아닌 객체를 거부한다', () => {
  const store = freshStore();
  assert.throws(() => store.importObject({ hello: 'world' }), /TRACK DECK 백업 파일이 아니에요/);
  assert.throws(() => store.importObject(null), /읽을 수 없어요/);
  assert.throws(() => store.importObject('nope'), /읽을 수 없어요/);
});

test('타입이 어긋난 백업을 거부한다', () => {
  const store = freshStore();
  assert.throws(() => store.importObject({ app: 'DRAMA BOX', works: 'broken' }), /형식이 올바르지 않아요/);
  assert.throws(() => store.importObject({ app: 'DRAMA BOX', sources: {} }), /형식이 올바르지 않아요/);
  assert.throws(() => store.importObject({ app: 'DRAMA BOX', segments: 42 }), /형식이 올바르지 않아요/);
});

test('항목이 전부 깨진 백업을 거부한다', () => {
  const store = freshStore();
  assert.throws(() => store.importObject({
    app: 'DRAMA BOX',
    works: { '1bad': { name: 'no id' }, '2bad': [] },
    segments: [{ nope: 1 }],
  }), /손상되어 불러올 수 없어요/);
});

test('일부만 깨진 백업은 좋은 항목만 반영하고 dropped 를 알린다', () => {
  const store = freshStore();
  const summary = store.importObject({
    app: 'DRAMA BOX',
    sources: [{ id: 'src_1', folderId: '1AbCdEfGhIjKlMnOpQrStUvWxYz' }, { id: 'src_2', folderId: '' }],
    works: { '1badWorkId000000000000000': [] },
    segments: [{ id: 'seg_1', workId: 'w', trackId: 't', a: 'x' }],
  });
  assert.equal(summary.sources, 1);
  assert.equal(summary.dropped, 2);
  assert.equal(store.sources.length, 1);
});

/* ---------- 4. 프로토타입 오염 차단 ---------- */
test('__proto__ 키가 프로토타입을 오염시키지 않는다', () => {
  const store = freshStore();
  const payload = JSON.parse('{"app":"DRAMA BOX","works":{"__proto__":{"polluted":"yes"}},"settings":{"__proto__":{"polluted":"yes"}}}');
  try { store.importObject(payload); } catch { /* 내용이 없어 거부될 수 있다 */ }
  assert.equal({}.polluted, undefined, 'Object.prototype 이 오염됐다');
  assert.equal(Object.prototype.polluted, undefined);
});

/* ---------- 5. 저장 실패 알림 ---------- */
test('저장에 실패하면 false 를 돌려주고 onSaveError 를 부른다', () => {
  const store = freshStore();
  let called = 0;
  store.onSaveError = () => { called += 1; };
  store.setSetting('theme', 'light');     // 정상 저장
  assert.equal(called, 0);
  failWrite = true;
  const ok = store.save();
  failWrite = false;
  assert.equal(ok, false);
  assert.equal(called, 1);
  store.save();                             // 8초 안에는 다시 알리지 않는다
  assert.equal(called, 1);
});

/* ---------- 6. 저장소 읽기 방어 ---------- */
test('저장소가 깨져 있어도 기본값으로 뜬다', () => {
  mem.clear();
  mem.set(KEY, '{not json');
  const store = new Store();
  assert.equal(store.settings.theme, 'system');
  mem.set(KEY, JSON.stringify({ settings: { theme: 'pink', skipSec: 'x' }, sources: 'nope' }));
  const store2 = new Store();
  assert.equal(store2.settings.theme, 'system');
  assert.equal(store2.settings.skipSec, 15);
  assert.deepEqual(store2.sources, []);
});

const failed = results.filter(([s]) => s === 'FAIL');
for (const [s, name] of results) console.log(`${s === 'ok' ? '✓' : '✗'} ${name}`);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);

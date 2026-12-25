/**
 * ID3v2 APIC 파서 단위 테스트 (node tools/test_id3.mjs)
 * 합성 ID3v2.2(PIC) · v2.3(APIC, big-endian) · v2.4(APIC, synchsafe) 버퍼로
 * PNG/JPEG 추출 · 128KB 잘림 · 확장 헤더 · 앞표지 우선 선택을 검증한다.
 */
import { parseId3Header, parseId3Cover } from '../js/id3.js';

const enc = (s) => new TextEncoder().encode(s);
function ss(n) { return [(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]; }
function be32(n) { return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]; }
function be24(n) { return [(n >>> 16) & 255, (n >>> 8) & 255, n & 255]; }
function cat(...arrs) {
  const len = arrs.reduce((a, b) => a + b.length, 0);
  const o = new Uint8Array(len);
  let p = 0;
  for (const a of arrs) { o.set(a, p); p += a.length; }
  return o;
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

function frame(id, body, v) {
  const idb = enc(id);
  if (v === 2) return cat(idb, new Uint8Array(be24(body.length)), body);
  const size = v === 4 ? ss(body.length) : be32(body.length);
  return cat(idb, new Uint8Array(size), new Uint8Array([0, 0]), body);
}
function apicBody(encByte, mime, desc, picType, data) {
  const parts = [new Uint8Array([encByte])];
  if (encByte === 1) {
    const u16 = [];
    for (const ch of desc) u16.push(ch.charCodeAt(0), 0);
    parts.push(enc(mime + '\0'), new Uint8Array([picType]), new Uint8Array([0xff, 0xfe]), new Uint8Array(u16), new Uint8Array([0, 0]));
  } else {
    parts.push(enc(mime + '\0'), new Uint8Array([picType]), enc(desc), new Uint8Array([0]));
  }
  parts.push(data);
  return cat(...parts);
}
function tag(v, frames, flags = 0, pad = 16) {
  const body = cat(...frames, new Uint8Array(pad));
  return cat(enc('ID3'), new Uint8Array([v, 0, flags]), new Uint8Array(ss(body.length)), body);
}

let fails = 0;
function ok(name, cond) { console.log((cond ? 'PASS ' : 'FAIL ') + name); if (!cond) fails += 1; }

// ID3v2.4 · APIC(UTF-8 설명) · PNG
const t24 = tag(4, [frame('TIT2', cat(new Uint8Array([3]), enc('title')), 4), frame('APIC', apicBody(3, 'image/png', '앞표지', 3, PNG), 4)]);
let h = parseId3Header(t24);
ok('v2.4 header', h && h.major === 4 && h.tagSize === t24.length - 10 && h.needed === t24.length);
let r = parseId3Cover(t24);
ok('v2.4 APIC png', r.isId3 && r.complete && r.cover && r.cover.mime === 'image/png' && r.cover.data.length === PNG.length && r.cover.pictureType === 3);

// ID3v2.3 · APIC(UTF-16 설명) · JPEG
const t23 = tag(3, [frame('APIC', apicBody(1, 'image/jpeg', 'front', 3, JPG), 3)]);
r = parseId3Cover(t23);
ok('v2.3 APIC jpeg (utf16 desc)', r.cover && r.cover.mime === 'image/jpeg' && r.cover.data.length === JPG.length);

// ID3v2.2 · PIC
const picBody = cat(new Uint8Array([0]), enc('PNG'), new Uint8Array([3]), enc('desc'), new Uint8Array([0]), PNG);
const t22 = tag(2, [cat(enc('PIC'), new Uint8Array(be24(picBody.length)), picBody)]);
r = parseId3Cover(t22);
ok('v2.2 PIC png', r.cover && r.cover.mime === 'image/png' && r.cover.data.length === PNG.length);

// 128KB만 받았을 때: APIC 이미지가 300KB라 태그가 아직 덜 받음
const HUGE = new Uint8Array(300000);
HUGE.set(PNG, 0);
const hugeTag = tag(4, [frame('APIC', apicBody(0, 'image/png', 'front', 3, HUGE), 4)], 0, 0);
const cut = hugeTag.subarray(0, 131072);
h = parseId3Header(cut);
ok('header from 128KB slice', h && h.tagSize === hugeTag.length - 10 && cut.length < h.needed);
r = parseId3Cover(cut);
ok('truncated: incomplete, cover null', r.isId3 && !r.complete && r.cover === null);
const whole = parseId3Cover(hugeTag);
ok('full huge tag -> png', whole.complete && whole.cover && whole.cover.mime === 'image/png' && whole.cover.data.length === HUGE.length);

// APIC 없음
const tNo = tag(4, [frame('TIT2', cat(new Uint8Array([3]), enc('title')), 4)]);
r = parseId3Cover(tNo);
ok('no APIC -> null', r.isId3 && r.cover === null);

// ID3 아님
ok('not ID3', parseId3Header(new Uint8Array(64)) === null && parseId3Cover(new Uint8Array(64)).isId3 === false);

// APIC 두 개 — 앞표지(type 3) 우선
const t2 = tag(4, [frame('APIC', apicBody(0, 'image/jpeg', 'other', 4, JPG), 4), frame('APIC', apicBody(0, 'image/png', 'front', 3, PNG), 4)]);
r = parseId3Cover(t2);
ok('prefer front cover', r.cover && r.cover.mime === 'image/png');

// ID3v2.4 확장 헤더 건너뛰기
const ext = cat(new Uint8Array(ss(6)), new Uint8Array([1, 0]));
const body24 = cat(ext, frame('APIC', apicBody(0, 'image/png', '', 3, PNG), 4), new Uint8Array(8));
const t24x = cat(enc('ID3'), new Uint8Array([4, 0, 0x40]), new Uint8Array(ss(body24.length)), body24);
r = parseId3Cover(t24x);
ok('v2.4 ext header', r.cover && r.cover.mime === 'image/png');

console.log(fails ? `FAILED ${fails}` : 'ALL PASS');
process.exit(fails ? 1 : 0);

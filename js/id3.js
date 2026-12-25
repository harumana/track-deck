/**
 * TRACK DECK v2.3 — MP3 내장 앨범 아트(ID3v2 APIC/PIC) 추출기 (순수 JS, 외부 라이브러리 없음).
 *
 *  · ID3v2.2(PIC, 3바이트 프레임) · ID3v2.3(APIC, big-endian 크기) · ID3v2.4(APIC, synchsafe 크기) 지원
 *  · 파일 전체를 받지 않는다 — 먼저 128KB만 받아 10바이트 헤더의 tagSize를 보고,
 *    태그가 그보다 크면 태그 끝(최대 4MB)까지만 추가로 받는다.
 *  · 앞 10바이트 헤더만 검사하는 parseId3Header()와, 받은 바이트에서 커버를 꺼내는 parseId3Cover()로 나뉜다.
 */

export const ID3_RANGE_BYTES = 128 * 1024;        // 첫 요청: Range: bytes=0-131071
export const ID3_MAX_TAG_BYTES = 4 * 1024 * 1024; // 태그가 아무리 커도 앞 4MB까지만 읽는다

const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp'];

/** synchsafe 4바이트 (각 바이트 7비트) */
export function synchsafe(b, o = 0) {
  return ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) | ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f);
}

function be32(b, o) {
  return (((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0);
}

function be24(b, o) {
  return ((b[o] << 16) | (b[o + 1] << 8) | b[o + 2]) >>> 0;
}

function ascii(b, o, len) {
  let s = '';
  for (let i = 0; i < len; i += 1) {
    const c = b[o + i];
    if (c == null) break;
    s += String.fromCharCode(c);
  }
  return s;
}

/** ID3v2 10바이트 헤더만 읽는다 — "ID3"가 아니면 null */
export function parseId3Header(bytes) {
  if (!bytes || bytes.length < 10) return null;
  if (bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return null; // "ID3"
  const major = bytes[3];
  const minor = bytes[4];
  const flags = bytes[5];
  if (major < 2 || major > 4) return null;
  // 크기 바이트의 최상위 비트가 서 있으면 synchsafe가 아니다 (손상된 헤더)
  if ((bytes[6] | bytes[7] | bytes[8] | bytes[9]) & 0x80) return null;
  const tagSize = synchsafe(bytes, 6);
  if (tagSize <= 0) return null;
  const hasFooter = major === 4 && (flags & 0x10) !== 0;
  return { major, minor, flags, tagSize, needed: 10 + tagSize, total: 10 + tagSize + (hasFooter ? 10 : 0) };
}

/** 선언된 MIME보다 실제 바이트(매직 넘버)를 우선해 이미지 종류를 판별한다 */
function sniffImageMime(data, declared) {
  if (!data || data.length < 12) return '';
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return 'image/png';
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x38) return 'image/gif';
  if (data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46
      && data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50) return 'image/webp';
  if (data[0] === 0x42 && data[1] === 0x4d) return 'image/bmp';
  const d = String(declared || '').trim().toLowerCase().replace('image/jpg', 'image/jpeg');
  return IMAGE_MIMES.includes(d) ? d : '';
}

/** v2.4 프레임 단위 unsynchronisation 해제 (0xFF 0x00 → 0xFF) */
function deUnsync(data) {
  const out = new Uint8Array(data.length);
  let n = 0;
  for (let i = 0; i < data.length; i += 1) {
    out[n] = data[i];
    n += 1;
    if (data[i] === 0xff && data[i + 1] === 0x00) i += 1;
  }
  return out.subarray(0, n);
}

/** APIC(v2.3/v2.4) · PIC(v2.2) 프레임 본문 → { mime, data, pictureType } | null */
function parsePictureFrame(buf, start, end, major) {
  let p = start;
  if (p >= end) return null;
  const enc = buf[p];
  p += 1;
  if (enc > 3) return null;

  let declared = '';
  if (major === 2) {
    if (p + 3 > end) return null;
    const fmt = ascii(buf, p, 3).toUpperCase();
    p += 3;
    if (fmt === 'PNG') declared = 'image/png';
    else if (fmt === 'JPG' || fmt === 'JPE') declared = 'image/jpeg';
    else if (fmt === 'GIF') declared = 'image/gif';
    else if (fmt === 'BMP') declared = 'image/bmp';
    else declared = fmt.toLowerCase();
  } else {
    let z = p;
    while (z < end && buf[z] !== 0) z += 1;
    if (z >= end) return null;
    declared = ascii(buf, p, z - p).trim().toLowerCase();
    p = z + 1;
  }
  // 외부 링크("-->url")는 이미지 데이터가 아니다
  if (declared.startsWith('-->')) return null;

  if (p >= end) return null;
  const pictureType = buf[p];
  p += 1;

  // 설명(description) 문자열 건너뛰기 — 인코딩에 따라 종료 문자가 다르다
  if (enc === 1 || enc === 2) {
    let z = p;
    let found = -1;
    while (z + 1 < end) {
      if (buf[z] === 0 && buf[z + 1] === 0) { found = z; break; }
      z += 2;
    }
    if (found < 0) return null;
    p = found + 2;
  } else {
    let z = p;
    while (z < end && buf[z] !== 0) z += 1;
    p = z < end ? z + 1 : end;
  }
  if (p >= end) return null;

  const data = buf.subarray(p, end);
  const mime = sniffImageMime(data, declared);
  if (!mime) return null;
  return { mime, data, pictureType };
}

/**
 * 받은 바이트에서 ID3v2 태그의 앨범 아트를 꺼낸다.
 * @returns {{ isId3: boolean, major?: number, tagSize?: number, needed?: number,
 *             complete?: boolean, cover?: { mime: string, data: Uint8Array, pictureType: number } | null }}
 */
export function parseId3Cover(bytes) {
  const head = parseId3Header(bytes);
  if (!head) return { isId3: false, cover: null };
  const tagEnd = Math.min(bytes.length, head.needed);
  const complete = bytes.length >= head.needed;
  const out = {
    isId3: true, major: head.major, minor: head.minor, tagSize: head.tagSize,
    needed: head.needed, complete, cover: null,
  };
  if (tagEnd <= 10) return out;

  let pos = 10;
  // 확장 헤더 건너뛰기
  if (head.flags & 0x40) {
    if (head.major === 3) {
      if (pos + 4 > tagEnd) return out;
      pos += 4 + be32(bytes, pos);
    } else if (head.major === 4) {
      if (pos + 4 > tagEnd) return out;
      const extSize = synchsafe(bytes, pos);
      if (extSize < 6) return out;
      pos += extSize;
    }
  }

  let fallback = null;   // 앞표지(3)가 아니더라도 괜찮은 첫 APIC
  let guard = 0;
  while (pos < tagEnd && guard < 4096) {
    guard += 1;
    if (bytes[pos] === 0) break; // 패딩

    let id = '';
    let size = 0;
    let flags1 = 0;
    let flags2 = 0;
    let headerLen = 10;
    if (head.major === 2) {
      if (pos + 6 > tagEnd) break;
      id = ascii(bytes, pos, 3);
      size = be24(bytes, pos + 3);
      headerLen = 6;
    } else {
      if (pos + 10 > tagEnd) break;
      id = ascii(bytes, pos, 4);
      size = head.major === 4 ? synchsafe(bytes, pos + 4) : be32(bytes, pos + 4);
      flags1 = bytes[pos + 8];
      flags2 = bytes[pos + 9];
      headerLen = 10;
    }
    if (size <= 0 || !/^[A-Z0-9]{3,4}$/.test(id)) break;

    const bodyStart = pos + headerLen;
    const bodyEnd = bodyStart + size;
    if (bodyEnd > tagEnd) break; // 아직 덜 받은 프레임 — 여기서 멈춘다

    pos = bodyEnd;
    if (id !== 'APIC' && id !== 'PIC') continue;

    let frame = bytes.subarray(bodyStart, bodyEnd);
    if (head.major === 4) {
      // 프레임 플래그: 그룹(0x40), 압축(0x08), 암호화(0x04), unsync(0x02), 데이터 길이(0x01)
      if (flags2 & 0x0c) continue;
      if (flags2 & 0x01) {
        if (frame.length < 4) continue;
        frame = frame.subarray(4);
      }
      if (flags2 & 0x02) frame = deUnsync(frame);
    } else if (head.major === 3) {
      // 압축(0x80) · 암호화(0x40) 프레임은 건너뛴다
      if (flags2 & 0xc0) continue;
    } else if (flags1 || flags2) {
      continue;
    }

    const pic = parsePictureFrame(frame, 0, frame.length, head.major);
    if (!pic) continue;
    if (pic.pictureType === 3) { out.cover = pic; return out; }
    if (!fallback) fallback = pic;
  }
  out.cover = fallback;
  return out;
}

#!/usr/bin/env python3
"""TRACK DECK v2.3 QA — Playwright 검증.

  A) MP3 내장 ID3v2 APIC 앨범 아트 자동 추출 (모의 OAuth 드라이브, 서비스 워커 차단)
     · 합성 ID3v2.3(APIC, big-endian / JPEG·UTF-16 설명) · ID3v2.4(APIC, synchsafe / PNG) 버퍼
     · Range: bytes=0-131071 첫 요청 → 태그가 128KB보다 크면 태그 끝까지만 두 번째 Range
     · 4MB 상한(태그가 4MB 초과여도 bytes=0-4194303까지만) · 50~150MB 전체 다운로드 없음
     · 별도 표지(coverId)가 있으면 1순위 (그 트랙에는 Range 요청 안 함)
     · APIC 없는 작품은 'none'도 IndexedDB coverCache에 캐시 → 재방문 요청 0회
     · 준비되면 보관함(커버플로우·목록) · 플레이어 큰 아트 · 미니 플레이어 · MediaSession 아트 자동 반영
     · 동시 요청 ≤ 3 (페이지 fetch 계측) · 화면 밖 커버플로우 카드는 바로 요청하지 않음
     · IndexedDB drama-box v1(playCache) → v2(playCache + coverCache) 업그레이드 시 기존 playCache 보존
  B) 커버플로우 인디케이터: 작품 30개 → 점 30개 대신 '1 / 30' 알약 숫자, 스와이프 시 '2 / 30'
     (작품 6개 샘플은 기존 점 유지)
  C) 하단 도크 여백: scroll-padding-bottom · .app padding-bottom · '모든 작품' 제목 여백,
     짧은 화면(390×780)에서도 목록 끝·제목이 도크에 가리지 않음
  D) 서비스 워커: 캐시 이름 track-deck-v2.4.1 (js/id3.js 포함), 버전 2.4.1

  python3 tools/qa_v23.py
  DRAMA_QA_OUT=/workspace/downloads/track_deck/qa_v23  (캡처 기본 경로: /workspace/downloads/track_deck)
"""
import io
import json
import os
import pathlib
import re
import socket
import struct
import sys
import threading
import time
import zlib
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = pathlib.Path(os.environ.get("DRAMA_QA_OUT", "/workspace/downloads/track_deck/qa_v23"))
CAPTURE_DIR = pathlib.Path(os.environ.get("DRAMA_QA_CAPTURE", "/workspace/downloads/track_deck"))
CHROMELIBS = os.environ.get("DRAMA_QA_CHROMELIBS", "/workspace/.local/chromelibs/usr/lib/x86_64-linux-gnu")
if pathlib.Path(CHROMELIBS).is_dir():
    os.environ["LD_LIBRARY_PATH"] = CHROMELIBS + ":" + os.environ.get("LD_LIBRARY_PATH", "")

os.environ.setdefault("PLAYWRIGHT_BROWSERS_PATH", os.path.expanduser("~/.cache/ms-playwright"))
if not pathlib.Path(os.environ["PLAYWRIGHT_BROWSERS_PATH"]).is_dir() and pathlib.Path("/workspace/.cache/ms-playwright").is_dir():
    os.environ["PLAYWRIGHT_BROWSERS_PATH"] = "/workspace/.cache/ms-playwright"

from playwright.sync_api import sync_playwright  # noqa: E402

from PIL import Image  # noqa: E402

FOLDER = "application/vnd.google-apps.folder"
CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Authorization, Range, Content-Type",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Expose-Headers": "*",
}
RANGE_FIRST = 131072            # Range: bytes=0-131071
MAX_TAG = 4 * 1024 * 1024       # 4MB 상한


def make_img(fmt, rgb, size=(128, 128)):
    buf = io.BytesIO()
    img = Image.new("RGB", size, rgb)
    img.save(buf, fmt, quality=82) if fmt == "JPEG" else img.save(buf, fmt)
    return buf.getvalue()


PNG_A = make_img("PNG", (255, 140, 90))
PNG_B = make_img("PNG", (90, 170, 250))
PNG_C = make_img("PNG", (90, 210, 130))
JPG_A = make_img("JPEG", (170, 110, 240))
JPG_B = make_img("JPEG", (240, 200, 70))
SEP_IMG = make_img("JPEG", (40, 200, 220))


def synchsafe(n):
    return bytes([(n >> 21) & 0x7F, (n >> 14) & 0x7F, (n >> 7) & 0x7F, n & 0x7F])


def be32(n):
    return struct.pack(">I", n)


def be24(n):
    return struct.pack(">I", n)[1:]


def frame(fid, body, ver):
    if ver == 2:
        return fid.encode("ascii") + be24(len(body)) + body
    size = synchsafe(len(body)) if ver == 4 else be32(len(body))
    return fid.encode("ascii") + size + b"\x00\x00" + body


def apic_body(enc, mime, desc, pic_type, data):
    b = bytes([enc]) + mime.encode("ascii") + b"\x00" + bytes([pic_type])
    if enc == 1:
        b += b"\xff\xfe" + desc.encode("utf-16-le") + b"\x00\x00"
    else:
        b += desc.encode("utf-8") + b"\x00"
    return b + data


def make_id3(ver, frames, pad=0, flags=0):
    body = b"".join(frames) + b"\x00" * pad
    return b"ID3" + bytes([ver, 0, flags]) + synchsafe(len(body)) + body


def text_frame(ver, text):
    return frame("TIT2", bytes([3]) + text.encode("utf-8"), ver)


# ── 30개 작품 정의: 각 작품의 첫 트랙 파일(합성 MP3) ─────────────────────────
NAMES = [
    "신입사원", "고란이 전", "3월의 보름을 조심하라", "유실", "해후", "PASSION (패션)", "반칙",
    "W07", "W08", "W09", "W10", "W11", "W12", "W13", "W14", "W15", "W16", "W17",
    "W18", "W19", "W20", "W21", "W22", "W23", "W24", "W25", "W26", "W27", "W28", "W29",
]
N_WORKS = 30
WORK_IDS = [f"1WorkFolder{i:018d}" for i in range(N_WORKS)]
TRACK_IDS = [f"1TrackFile{i:018d}" for i in range(N_WORKS)]
COVER_SEP_ID = "1CoverFileSep0000000000"

MEDIA = {}        # fileId → bytes (전체 파일)
MIME = {}         # fileId → content-type
META = {}         # 기대값 기록
NONE_INDEXES = {3, 4, 9, 12, 15, 18, 21, 24, 27}


def build_media():
    # W00: ID3v2.4 APIC PNG (작은 태그 → 128KB 한 번으로 끝)
    t0 = make_id3(4, [text_frame(4, "신입사원 1화"), frame("APIC", apic_body(3, "image/png", "앞표지", 3, PNG_A), 4)])
    MEDIA[TRACK_IDS[0]] = t0 + b"\x00" * 2048
    META["W00"] = {"tag": len(t0), "mime": "image/png", "ranges": [RANGE_FIRST - 1]}

    # W01: ID3v2.3 APIC JPEG (UTF-16 설명)
    t1 = make_id3(3, [frame("APIC", apic_body(1, "image/jpeg", "front", 3, JPG_A), 3)])
    MEDIA[TRACK_IDS[1]] = t1 + b"\x00" * 4096
    META["W01"] = {"tag": len(t1), "mime": "image/jpeg", "ranges": [RANGE_FIRST - 1]}

    # W02: 태그가 128KB보다 큼(약 160KB) → 두 번째 Range로 태그 끝까지만
    big_png = PNG_B + b"\x00" * (160 * 1024)
    t2 = make_id3(4, [frame("APIC", apic_body(0, "image/png", "", 3, big_png), 4)])
    MEDIA[TRACK_IDS[2]] = t2 + b"\x00" * 300_000
    META["W02"] = {"tag": len(t2), "mime": "image/png", "ranges": [RANGE_FIRST - 1, len(t2) - 1], "total": len(MEDIA[TRACK_IDS[2]])}

    # W03: APIC 없음 (TIT2만)
    MEDIA[TRACK_IDS[3]] = make_id3(4, [text_frame(4, "유실 1화")], pad=32) + b"\x01" * 1024

    # W04: ID3 아님
    MEDIA[TRACK_IDS[4]] = b"\x00\x00\x00\x00" * 2048

    # W05: 별도 표지 파일(coverId)이 있는 작품 → 첫 트랙 Range 요청 없음
    MEDIA[TRACK_IDS[5]] = make_id3(4, [frame("APIC", apic_body(0, "image/png", "", 3, PNG_C), 4)])
    META["W05_no_range"] = True
    MEDIA[COVER_SEP_ID] = SEP_IMG
    MIME[COVER_SEP_ID] = "image/jpeg"

    # W06: 선언 태그 크기 4.6MB(> 4MB 상한) — APIC는 200KB 지점에 있음 → 두 번째 요청은 0-4194303
    head_big = text_frame(4, "반칙 1화 " + "A" * 200_000)
    t6_body_frames = [head_big, frame("APIC", apic_body(0, "image/png", "", 3, PNG_C), 4)]
    t6 = make_id3(4, t6_body_frames, pad=4_600_000 - sum(len(f) for f in t6_body_frames))
    MEDIA[TRACK_IDS[6]] = t6 + b"\x00" * 100_000
    META["W06"] = {"tag": len(t6), "mime": "image/png", "ranges": [RANGE_FIRST - 1, MAX_TAG - 1], "total": len(MEDIA[TRACK_IDS[6]])}

    specs = {
        7: (4, "png", PNG_A), 8: (3, "jpeg", JPG_B), 10: (4, "png", PNG_B), 11: (3, "png", PNG_C),
        13: (4, "jpeg", JPG_A), 14: (4, "png", PNG_A), 16: (3, "jpeg", JPG_B), 17: (4, "png", PNG_C),
        19: (3, "jpeg", JPG_A), 20: (4, "png", PNG_B), 22: (4, "png", PNG_C), 23: (3, "jpeg", JPG_B),
        25: (4, "png", PNG_A), 26: (4, "jpeg", JPG_A), 28: (3, "png", PNG_B), 29: (4, "png", PNG_C),
    }
    for i in range(7, N_WORKS):
        if i in NONE_INDEXES:
            data = make_id3(4, [text_frame(4, f"{NAMES[i]} 1화")], pad=24) if i % 2 else b"\x00\x00\x00\x00" * 1024
            MEDIA[TRACK_IDS[i]] = data
        else:
            ver, kind, img = specs[i]
            mime = "image/png" if kind == "png" else "image/jpeg"
            enc = 3 if ver == 4 else 0
            t = make_id3(ver, [frame("APIC", apic_body(enc, mime, "cover", 3, img), ver)], pad=32)
            MEDIA[TRACK_IDS[i]] = t + b"\x00" * 2048
            META[f"W{i:02d}"] = {"tag": len(t), "mime": mime, "ranges": [RANGE_FIRST - 1]}
    MIME[TRACK_IDS[0]] = MIME[TRACK_IDS[1]] = "audio/mpeg"


GIS_STUB = r"""
(() => {
  const mk = () => ({
    callback: null, error_callback: null,
    requestAccessToken() {
      setTimeout(() => { if (this.callback) this.callback({ access_token: 'qa-token-1', expires_in: 3600 }); }, 10);
    },
  });
  window.google = { accounts: { oauth2: { initTokenClient: mk, revoke: () => {} } } };
})();
"""

INSTRUMENT = r"""
(() => {
  window.__fetchStat = { active: 0, max: 0, rangeTotal: 0 };
  const orig = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : ((input && input.url) || '');
    let range = '';
    try {
      const h = init && init.headers;
      if (h && typeof h.get === 'function') range = h.get('range') || '';
      else if (h) range = h.Range || h.range || '';
    } catch (e) {}
    const isRange = !!range && /alt=media/.test(url) && url.startsWith('https://www.googleapis.com/');
    if (!isRange) return orig(input, init);
    window.__fetchStat.active += 1;
    window.__fetchStat.rangeTotal += 1;
    window.__fetchStat.max = Math.max(window.__fetchStat.max, window.__fetchStat.active);
    try {
      await new Promise((r) => setTimeout(r, 60));
      return await orig(input, init);
    } finally {
      window.__fetchStat.active -= 1;
    }
  };
  const MM = window.MediaMetadata;
  window.__qaMeta = null;
  if (MM) {
    window.MediaMetadata = function (init) { window.__qaMeta = init; try { window.__qaMetaArtwork = (init.artwork || []).map((a) => a.src); } catch (e) {} return new MM(init); };
    window.MediaMetadata.prototype = MM.prototype;
  }
})();
"""


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args, **kwargs):
        pass


def serve(directory):
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()
    handler = partial(QuietHandler, directory=str(directory))
    httpd = ThreadingHTTPServer(("127.0.0.1", port), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, f"http://127.0.0.1:{port}"


def seed_script(data):
    return "(() => { try { localStorage.setItem('dramabox.v1', %s); } catch (e) {} })();" % json.dumps(json.dumps(data))


def oauth_source():
    now = int(time.time() * 1000)
    return {
        "id": "src_qa_oauth", "label": "01. 드씨", "kind": "oauth", "folderId": "1RootFolder0000000000000",
        "apiKey": "", "email": "qa@example.com", "name": "QA", "token": "qa-token-1",
        "expiresAt": now + 3600 * 1000, "addedAt": now, "lastSync": now, "error": "",
    }


def base_data(theme="dark"):
    now = int(time.time() * 1000)
    works = {}
    for i in range(N_WORKS):
        works[WORK_IDS[i]] = {
            "id": WORK_IDS[i], "sourceId": "src_qa_oauth", "name": NAMES[i], "folderId": WORK_IDS[i], "order": i,
            "coverId": COVER_SEP_ID if i == 5 else None, "coverThumb": None,
            "tracks": [{"id": TRACK_IDS[i], "name": "1화", "sub": None, "size": 100, "duration": 600}],
            "scannedAt": now - 5000, "folderCount": 0,
        }
    return {
        "version": 2,
        "settings": {"theme": theme, "skipSec": 15, "artHidden": False, "viewMode": "flow"},
        "sources": [oauth_source()],
        "works": works,
        "positions": {}, "recent": [], "segments": [],
    }


def attach(pg, bag):
    pg.on("console", lambda m: bag["console"].append({"type": m.type, "text": m.text}) if m.type in ("error", "warning") else None)
    pg.on("pageerror", lambda e: bag["pageerror"].append(str(e)))


def fulfill_json(route, obj, status=200):
    route.fulfill(status=status, headers={"Content-Type": "application/json", **CORS}, body=json.dumps(obj))


def install_mock(ctx, log):
    def on_google(route):
        req = route.request
        if req.method == "OPTIONS":
            route.fulfill(status=204, headers=CORS, body="")
            return
        url = req.url
        auth = req.headers.get("authorization") or ""
        token = auth[7:] if auth.lower().startswith("bearer ") else ""
        if "/drive/v3/about" in url:
            fulfill_json(route, {"user": {"emailAddress": "qa@example.com", "displayName": "QA"}})
            return
        if "/drive/v3/files?" in url and "alt=media" not in url:
            log.append({"kind": "list", "url": url[:120], "token": token})
            fulfill_json(route, {"files": []})
            return
        m = re.search(r"/drive/v3/files/([^/?]+)", url)
        fid = m.group(1) if m else ""
        if "alt=media" in url:
            rng = req.headers.get("range") or ""
            mm = re.match(r"bytes=(\d+)-(\d+)$", rng.strip())
            data = MEDIA.get(fid)
            if mm:
                start, end = int(mm.group(1)), int(mm.group(2))
                log.append({"kind": "range", "file": fid, "token": token, "range": rng, "start": start, "end": end})
                if token != "qa-token-1":
                    fulfill_json(route, {"error": {"code": 401, "message": "Invalid Credentials"}}, status=401)
                    return
                if data is None:
                    route.fulfill(status=404, headers={"Content-Type": "text/plain", **CORS}, body="not found")
                    return
                if start >= len(data):
                    route.fulfill(status=416, headers={"Content-Type": "text/plain", "Content-Range": f"bytes */{len(data)}", **CORS}, body="")
                    return
                end2 = min(end, len(data) - 1)
                body = data[start:end2 + 1]
                headers = {
                    "Content-Type": MIME.get(fid, "audio/mpeg"),
                    "Content-Length": str(len(body)),
                    "Content-Range": f"bytes {start}-{end2}/{len(data)}",
                    "Accept-Ranges": "bytes",
                    **CORS,
                }
                route.fulfill(status=206, headers=headers, body=body)
                return
            log.append({"kind": "media_full", "file": fid, "token": token})
            if data is not None and fid == COVER_SEP_ID:
                route.fulfill(status=200, headers={"Content-Type": "image/jpeg", **CORS}, body=data)
                return
            if data is not None and fid in TRACK_IDS:
                # 재생 폴백(전체 다운로드) — 이 테스트에서는 요청 자체가 없어야 한다
                fulfill_json(route, {"error": {"code": 400, "message": "qa: full download not allowed"}}, status=400)
                return
            route.fulfill(status=404, headers={"Content-Type": "text/plain", **CORS}, body="not found")
            return
        fulfill_json(route, {})

    def on_thumb(route):
        log.append({"kind": "thumb", "url": route.request.url})
        route.fulfill(status=404, headers={"Content-Type": "text/plain", **CORS}, body="no thumb")

    ctx.route("https://www.googleapis.com/**", on_google)
    ctx.route("https://lh3.googleusercontent.com/**", on_thumb)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    CAPTURE_DIR.mkdir(parents=True, exist_ok=True)
    build_media()
    httpd, base = serve(ROOT)
    report = {"ok": True, "checks": {}, "shots": [], "errors": []}
    failures = []

    def check(name, cond, detail=None):
        report["checks"][name] = {"ok": bool(cond), "detail": detail}
        if not cond:
            failures.append(name)
        print(("PASS " if cond else "FAIL ") + name + ((" :: " + json.dumps(detail, ensure_ascii=False)[:500]) if detail is not None and not cond else ""))

    def shot(pg, name, target_dir=None):
        path = (target_dir or OUT) / name
        pg.screenshot(path=str(path))
        report["shots"].append(str(path))
        return str(path)

    with sync_playwright() as p:
        browser = p.chromium.launch()

        # ══════════════ A) APIC 자동 추출 ══════════════
        bag = {"console": [], "pageerror": []}
        log = []
        ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2,
                                  color_scheme="dark", locale="ko-KR", has_touch=True, service_workers="block")

        # (0) v1 IndexedDB(playCache)를 먼저 만들어 두고 → 앱이 v2로 올릴 때 보존되는지
        p0 = ctx.new_page()
        p0.goto(base + "/", wait_until="domcontentloaded")
        p0.wait_for_timeout(200)
        made = p0.evaluate("""async () => {
          return await new Promise((resolve) => {
            const r = indexedDB.open('drama-box', 1);
            r.onupgradeneeded = () => { r.result.createObjectStore('playCache', { keyPath: 'id' }); };
            r.onsuccess = () => {
              const db = r.result;
              const tx = db.transaction('playCache', 'readwrite');
              tx.objectStore('playCache').put({ id: 'legacy-track-1', blob: new Blob(['legacy']), size: 6, cachedAt: 1, workId: 'old', trackName: '옛 트랙' });
              tx.oncomplete = () => { db.close(); resolve(true); };
              tx.onerror = () => resolve(false);
            };
            r.onerror = () => resolve(false);
          });
        }""")
        p0.close()

        ctx.add_init_script(seed_script(base_data(theme="dark")))
        ctx.add_init_script(INSTRUMENT)
        ctx.add_init_script(GIS_STUB)
        install_mock(ctx, log)

        pg = ctx.new_page()
        attach(pg, bag)
        pg.goto(base + "/", wait_until="domcontentloaded")
        try:
            pg.wait_for_function("""() => {
              const i = document.querySelector('.flow-card.on img[data-cover="apic"]');
              return i && (i.getAttribute('src') || '').startsWith('blob:') && i.complete && i.naturalWidth > 0;
            }""", timeout=15000)
        except Exception as e:
            report["wait_center_error"] = str(e)[:300]
        # v2.4.1: 가운데 + 좌우 3장씩 = 7장(W01·W02·W28·W29, W03·W27은 APIC 없음)도 불러올 때까지
        try:
            pg.wait_for_function("""() => {
              const imgs = [...document.querySelectorAll('.flow-card.near img[data-cover="apic"]')];
              return imgs.length >= 5 && imgs.every((i) => (i.getAttribute('src') || '').startsWith('blob:') && i.complete && i.naturalWidth > 0);
            }""", timeout=15000)
        except Exception as e:
            report["wait_side_error"] = str(e)[:300]
        pg.wait_for_timeout(600)

        s1 = pg.evaluate("""() => {
          const cards = [...document.querySelectorAll('.flow-card')];
          const near = cards.filter((c) => c.classList.contains('near')).map((c) => {
            const img = c.querySelector('img[data-cover="apic"]');
            const cover = c.querySelector('.cover');
            return {
              i: Number(c.dataset.i), label: c.getAttribute('aria-label'),
              img: !!img, blob: !!img && (img.getAttribute('src') || '').startsWith('blob:'),
              complete: img ? img.complete : false, nw: img ? img.naturalWidth : 0,
              broken: !!(cover && cover.classList.contains('cover-broken')),
            };
          });
          const fc = document.querySelector('.flow-count');
          return {
            version: window.DRAMA.version,
            brand: document.querySelector('.brand')?.textContent?.trim() || '',
            cards: cards.length,
            near,
            flowCount: fc ? fc.textContent.replace(/\\s+/g, ' ').trim() : null,
            flowCountB: fc ? fc.querySelector('b')?.textContent : null,
            flowDots: document.querySelectorAll('.flow-dots').length,
            dotsI: document.querySelectorAll('.flow-dots i').length,
            apic: window.DRAMA.apicState,
            fetchStat: window.__fetchStat,
            overflow: document.documentElement.scrollWidth - innerWidth,
          };
        }""")
        report["s1"] = s1
        check("v23_version_2_4_0", s1["version"] == "2.4.1", s1["version"])
        check("v23_indicator_pill_1_of_30", s1["flowCount"] == "1/ 30" and s1["flowCountB"] == "1" and s1["flowDots"] == 0 and s1["dotsI"] == 0,
              {"flowCount": s1["flowCount"], "flowDots": s1["flowDots"], "dotsI": s1["dotsI"]})
        near_by_i = {c["i"]: c for c in s1["near"]}
        check("v23_flow_center_apic_blob_png", near_by_i.get(0, {}).get("blob") and near_by_i.get(0, {}).get("nw", 0) > 0 and not near_by_i.get(0, {}).get("broken"), near_by_i.get(0))
        check("v23_flow_sides_apic_blob_jpeg_png",
              all(near_by_i.get(i, {}).get("blob") and near_by_i.get(i, {}).get("nw", 0) > 0 for i in (1, 29)),
              {1: near_by_i.get(1), 29: near_by_i.get(29)})
        apic_near = [i for i in near_by_i if i not in (3, 27)]
        check("v23_flow_seven_near_cards",
              sorted(near_by_i.keys()) == [0, 1, 2, 3, 27, 28, 29] and all(near_by_i[i].get("blob") and near_by_i[i].get("nw", 0) > 0 for i in apic_near),
              {k: (v.get("blob"), v.get("nw")) for k, v in near_by_i.items()})
        check("v23_mobile_no_h_overflow", s1["overflow"] <= 0, s1["overflow"])

        # 스와이프 → 2 / 30
        pg.evaluate("window.DRAMA.setFlow(1)")
        pg.wait_for_timeout(700)
        s2 = pg.evaluate("""() => { const fc = document.querySelector('.flow-count'); return { text: fc ? fc.textContent.replace(/\\s+/g, ' ').trim() : null, b: fc?.querySelector('b')?.textContent || '' }; }""")
        check("v23_indicator_after_swipe_2_of_30", s2["text"] == "2/ 30" and s2["b"] == "2", s2)
        pg.evaluate("window.DRAMA.setFlow(0)")
        pg.wait_for_timeout(500)

        # Range 요청 검증
        range_by_file = {}
        for e in log:
            if e["kind"] == "range":
                range_by_file.setdefault(e["file"], []).append(e)

        r00 = range_by_file.get(TRACK_IDS[0], [])
        check("v23_range_first_128k_bearer_w00", len(r00) == 1 and r00[0]["range"] == "bytes=0-131071" and r00[0]["token"] == "qa-token-1", r00)

        r01 = range_by_file.get(TRACK_IDS[1], [])
        check("v23_range_first_128k_w01_jpeg", len(r01) == 1 and r01[0]["range"] == "bytes=0-131071", r01)

        # W02: 태그 160KB → 두 번째 요청은 태그 끝까지만 (전체 파일 아님)
        r02 = range_by_file.get(TRACK_IDS[2], [])
        exp02 = META["W02"]
        ok02 = (len(r02) == 2 and r02[0]["range"] == "bytes=0-131071"
                and r02[1]["range"] == f"bytes=0-{exp02['tag'] - 1}"
                and exp02["ranges"][1] == exp02["tag"] - 1
                and exp02["tag"] - 1 < exp02["total"] - 1)
        check("v23_range_second_request_tag_bounded_w02", ok02, {"ranges": [x["range"] for x in r02], "meta": exp02})
        if len(r02) == 2:
            check("v23_no_full_file_download_w02", r02[1]["end"] < exp02["total"] - 1, {"end": r02[1]["end"], "total": exp02["total"]})

        # W06: 4MB 상한
        r06 = range_by_file.get(TRACK_IDS[6], [])
        check("v23_range_capped_4mb_w06", len(r06) == 2 and r06[0]["range"] == "bytes=0-131071" and r06[1]["range"] == f"bytes=0-{MAX_TAG - 1}", [x["range"] for x in r06])

        # W05 별도 표지 우선 → 트랙 Range 요청 없음
        check("v23_separate_cover_priority_w05_no_track_range", len(range_by_file.get(TRACK_IDS[5], [])) == 0, range_by_file.get(TRACK_IDS[5], []))

        # 화면 밖(뷰포트 + 500px 밖) 작품은 아직 요청하지 않음 — v2.4.1은 |offset| <= 3 까지 보이므로 W26(offset -4)·W20은 아직
        check("v23_offscreen_flow_cards_not_fetched", len(range_by_file.get(TRACK_IDS[20], [])) == 0 and len(range_by_file.get(TRACK_IDS[26], [])) == 0,
              {"W20": len(range_by_file.get(TRACK_IDS[20], [])), "W26": len(range_by_file.get(TRACK_IDS[26], []))})

        # 동시 요청 ≤ 3 · 화면 근처(커버플로우 on/side + 목록 윗부분)만 먼저 요청
        fs = s1["fetchStat"]
        check("v23_concurrency_max_3", 1 <= fs["max"] <= 3 and fs["rangeTotal"] >= 6, fs)
        check("v23_viewport_first_partial_prefetch", len(s1["apic"]["urls"]) + len(s1["apic"]["none"]) < 20,
              {"loaded": len(s1["apic"]["urls"]) + len(s1["apic"]["none"]), "of": 30})

        # IndexedDB v2 업그레이드 + coverCache + 기존 playCache 보존
        idb = pg.evaluate("""async () => {
          return await new Promise((resolve) => {
            const r = indexedDB.open('drama-box');
            r.onsuccess = () => {
              const db = r.result;
              const names = [...db.objectStoreNames];
              const tx = db.transaction(['coverCache', 'playCache'], 'readonly');
              const cg = tx.objectStore('coverCache').get(%s);
              const cn = tx.objectStore('coverCache').get(%s);
              const legacy = tx.objectStore('playCache').get('legacy-track-1');
              tx.oncomplete = () => {
                const c = cg.result, n = cn.result, l = legacy.result;
                resolve({
                  version: db.version, names,
                  ok: c ? { status: c.status, mime: c.mime, size: c.size, isBlob: c.blob instanceof Blob, trackId: c.trackId } : null,
                  none: n ? { status: n.status, blob: !!n.blob } : null,
                  legacy: l ? { ok: l.blob instanceof Blob, size: l.size, trackName: l.trackName } : null,
                });
                db.close();
              };
            };
            r.onerror = () => resolve({ error: String(r.error) });
          });
        }""" % (json.dumps(WORK_IDS[0]), json.dumps(WORK_IDS[3])))
        report["idb"] = idb
        check("v23_idb_v2_upgrade_keeps_playcache", idb.get("version") == 2 and "coverCache" in idb.get("names", []) and "playCache" in idb.get("names", []) and (idb.get("legacy") or {}).get("ok"), idb)
        check("v23_idb_covercache_ok_w00", (idb.get("ok") or {}).get("status") == "ok" and (idb.get("ok") or {}).get("isBlob") and (idb.get("ok") or {}).get("size", 0) > 0 and (idb.get("ok") or {}).get("mime") == "image/png",
              idb.get("ok"))
        check("v23_idb_covercache_none_w03", (idb.get("none") or {}).get("status") == "none" and not (idb.get("none") or {}).get("blob"), idb.get("none"))

        # ── 2회차 방문: IndexedDB 캐시 히트 → 네트워크 Range 요청 0회 ──
        before_files = set(range_by_file.keys())
        log.clear()
        pg.evaluate("window.__fetchStat.rangeTotal = 0; window.__fetchStat.max = 0; window.__fetchStat.active = 0;")
        pg.reload(wait_until="domcontentloaded")
        try:
            pg.wait_for_function("""() => {
              const i = document.querySelector('.flow-card.on img[data-cover="apic"]');
              return i && (i.getAttribute('src') || '').startsWith('blob:') && i.complete && i.naturalWidth > 0;
            }""", timeout=15000)
        except Exception as e:
            report["wait_reload_error"] = str(e)[:300]
        pg.wait_for_timeout(1200)
        after_ranges = [e for e in log if e["kind"] == "range"]
        fs2 = pg.evaluate("window.__fetchStat")
        s3 = pg.evaluate("""() => {
          const img = document.querySelector('.flow-card.on img[data-cover="apic"]');
          return { blob: !!img && (img.getAttribute('src') || '').startsWith('blob:'), nw: img ? img.naturalWidth : 0, text: document.querySelector('.flow-count')?.textContent.replace(/\\s+/g, ' ').trim() || '' };
        }""")
        check("v23_second_visit_center_from_idb", s3["blob"] and s3["nw"] > 0, s3)
        check("v23_second_visit_zero_range_requests", len(after_ranges) == 0 and fs2["rangeTotal"] == 0, {"ranges": [e["range"] for e in after_ranges], "stat": fs2})
        check("v23_second_visit_no_refetch_of_cached", not (before_files & {e["file"] for e in after_ranges}), list(before_files & {e["file"] for e in after_ranges}))
        shot(pg, "v23_mobile.png", CAPTURE_DIR)   # 첫 화면(다크): APIC 표지 커버플로우 + 1 / 30 알약

        # ── 플레이어 큰 아트 · 미니 플레이어 · MediaSession: W20(아직 안 불러온 작품)을 재생 → 플레이어가 열린 뒤 커버가 도착 ──
        pg.evaluate("window.DRAMA.playWork(window.DRAMA.store.work(%s), 0)" % json.dumps(WORK_IDS[20]))
        pg.wait_for_timeout(400)
        try:
            pg.wait_for_function("""() => {
              const i = document.querySelector('#art img[data-cover="apic"]');
              return i && (i.getAttribute('src') || '').startsWith('blob:') && i.complete && i.naturalWidth > 0;
            }""", timeout=15000)
        except Exception as e:
            report["wait_player_art_error"] = str(e)[:300]
        pl = pg.evaluate("""() => {
          const i = document.querySelector('#art img[data-cover="apic"]');
          return {
            playerOpen: document.querySelector('#player').classList.contains('open'),
            artBlob: !!i && (i.getAttribute('src') || '').startsWith('blob:'), artNW: i ? i.naturalWidth : 0,
            npTrack: document.querySelector('#npTrack')?.textContent || '',
            meta: window.__qaMeta ? { title: window.__qaMeta.title, artist: window.__qaMeta.artist, artwork: (window.__qaMeta.artwork || []).map((a) => a.src) } : null,
          };
        }""")
        report["player"] = pl
        check("v23_player_art_from_apic", pl["playerOpen"] and pl["artBlob"] and pl["artNW"] > 0, pl)
        check("v23_mediasession_artwork_blob", pl["meta"] and pl["meta"]["artwork"] and pl["meta"]["artwork"][0].startswith("blob:"), pl.get("meta"))
        pg.wait_for_timeout(3400)   # 모의 오디오 실패 토스트가 사라진 뒤 캡처
        shot(pg, "v23_apic_cover.png", CAPTURE_DIR)

        # 플레이어 닫기 → 미니 플레이어 표지
        pg.evaluate("window.DRAMA.closePlayer()")
        pg.wait_for_timeout(800)
        mini = pg.evaluate("""() => {
          const m = document.querySelector('#mini');
          const i = document.querySelector('#miniArt img');
          return { hidden: m.hidden, blob: !!i && (i.getAttribute('src') || '').startsWith('blob:'), nw: i ? i.naturalWidth : 0 };
        }""")
        check("v23_mini_art_from_apic", not mini["hidden"] and mini["blob"] and mini["nw"] > 0, mini)

        # ── 목록 스크롤: 모든 작품 표지(내장 APIC 포함) 로드 · none 작품은 탈락 ──
        pg.evaluate("window.__fetchStat.max = 0; window.__fetchStat.active = 0;")
        for _ in range(16):
            pg.evaluate("window.scrollBy(0, 520)")
            pg.wait_for_timeout(260)
        pg.evaluate("window.scrollTo(0, document.body.scrollHeight)")
        try:
            pg.wait_for_function("""() => {
              const st = window.DRAMA.apicState;
              return st.pending.length === 0 && st.running === 0 && st.urls.length >= 21;
            }""", timeout=20000)
        except Exception as e:
            report["wait_list_error"] = str(e)[:300]
        pg.wait_for_timeout(900)
        rows = pg.evaluate("""() => {
          const rows = [...document.querySelectorAll('.workitem')].map((r) => {
            const img = r.querySelector('img');
            const cover = r.querySelector('.cover');
            return { title: r.querySelector('.wi-title')?.textContent || '', cover: r.querySelector('.cover')?.dataset.wid || '',
              img: !!img, blob: !!img && (img.getAttribute('src') || '').startsWith('blob:'), nw: img ? img.naturalWidth : 0,
              kind: img ? img.dataset.cover : '', broken: !!(cover && cover.classList.contains('cover-broken')) };
          });
          const st = window.DRAMA.apicState;
          const dock = document.querySelector('.dock').getBoundingClientRect();
          const last = rows.length ? document.querySelectorAll('.workitem')[rows.length - 1].getBoundingClientRect() : null;
          const html = getComputedStyle(document.documentElement);
          const app = getComputedStyle(document.querySelector('.app'));
          const heading = document.querySelector('#view-library .flow + .sec-head');
          return {
            rows, apic: st, fetchStat: window.__fetchStat,
            dockTop: dock.top,
            lastBottom: last ? last.bottom : null,
            scrollPadBottom: html.scrollPaddingBottom,
            appPadBottom: app.paddingBottom,
            headingMarginTop: heading ? getComputedStyle(heading).marginTop : null,
            scrollY: window.scrollY, docH: document.documentElement.scrollHeight,
          };
        }""")
        report["list"] = {k: v for k, v in rows.items() if k != "rows"}
        by_title = {r["title"]: r for r in rows["rows"]}
        loaded = [r for r in rows["rows"] if r["blob"] and r["nw"] > 0]
        check("v23_worklist_30_rows", len(rows["rows"]) == 30, len(rows["rows"]))
        expect_cover = 30 - len(NONE_INDEXES)
        check("v23_worklist_covers_loaded_count", len(loaded) == expect_cover, {"loaded": len(loaded), "expected": expect_cover, "missing": [r["title"] for r in rows["rows"] if r["title"] not in {x["title"] for x in loaded}]})
        check("v23_worklist_apic_names_loaded", all(by_title.get(n, {}).get("blob") for n in ("신입사원", "고란이 전", "3월의 보름을 조심하라", "반칙", "PASSION (패션)")),
              {n: by_title.get(n) for n in ("신입사원", "고란이 전", "3월의 보름을 조심하라", "반칙", "PASSION (패션)")})
        check("v23_worklist_none_stays_gradient", not by_title.get("유실", {}).get("img") and not by_title.get("해후", {}).get("img"), {"유실": by_title.get("유실"), "해후": by_title.get("해후")})
        check("v23_no_full_media_downloads_for_apic", not any(e["kind"] == "media_full" and e["file"] in TRACK_IDS and e["file"] != TRACK_IDS[20] for e in log),
              [e for e in log if e["kind"] == "media_full"][:5])

        # ── 하단 여백: 목록 끝이 도크에 가리지 않음 ──
        check("v23_css_scroll_padding_bottom", rows["scrollPadBottom"] not in ("auto", "0px") and int(float(rows["scrollPadBottom"].replace("px", ""))) >= 190, rows["scrollPadBottom"])
        check("v23_css_app_padding_bottom", int(float(rows["appPadBottom"].replace("px", ""))) >= 220, rows["appPadBottom"])
        check("v23_css_heading_margin", int(float(rows["headingMarginTop"].replace("px", ""))) >= 28, rows["headingMarginTop"])
        check("v23_last_row_clears_dock_at_bottom", rows["lastBottom"] is not None and rows["lastBottom"] <= rows["dockTop"], {"lastBottom": rows["lastBottom"], "dockTop": rows["dockTop"]})

        # 짧은 화면(인앱 브라우저 웹 영역 ~780)에서도: 제목을 scrollIntoView 하면 도크 위로
        pg.set_viewport_size({"width": 390, "height": 780})
        pg.wait_for_timeout(400)
        sp = pg.evaluate("""() => {
          const h = document.querySelector('#view-library .flow + .sec-head');
          h.scrollIntoView({ block: 'end' });
          return new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(() => {
            const hr = h.getBoundingClientRect();
            const dr = document.querySelector('.dock').getBoundingClientRect();
            res({ headingBottom: hr.bottom, headingTop: hr.top, dockTop: dr.top, vh: innerHeight });
          })));
        }""")
        check("v23_short_viewport_heading_scrolls_above_dock", sp["headingBottom"] <= sp["dockTop"] and sp["headingTop"] >= 0, sp)
        pg.evaluate("window.scrollTo(0, document.body.scrollHeight)")
        pg.wait_for_timeout(300)
        last780 = pg.evaluate("""() => {
          const rows = document.querySelectorAll('.workitem');
          const last = rows[rows.length - 1].getBoundingClientRect();
          const dock = document.querySelector('.dock').getBoundingClientRect();
          return { lastBottom: last.bottom, dockTop: dock.top, vh: innerHeight };
        }""")
        check("v23_short_viewport_last_row_clears_dock", last780["lastBottom"] <= last780["dockTop"], last780)
        pg.set_viewport_size({"width": 390, "height": 844})
        pg.wait_for_timeout(300)

        # 콘솔/페이지 에러 (재생 폴백 리소스 오류는 제외)
        def real_errors():
            out = []
            for m in bag["console"]:
                if m["type"] != "error":
                    continue
                t = m["text"]
                if "Failed to load resource" in t or "net::ERR" in t:
                    continue
                out.append(m)
            return out
        errs = real_errors()
        check("v23_console_errors_0", len(errs) == 0, errs[:4])
        check("v23_page_errors_0", len(bag["pageerror"]) == 0, bag["pageerror"][:3])

        # 목록 캡처 (다크 · 내장 APIC 표지가 붙은 목록 + 미니 플레이어)
        pg.evaluate("window.scrollTo(0, document.body.scrollHeight)")
        pg.wait_for_timeout(700)
        shot(pg, "v23_mobile_list.png", CAPTURE_DIR)
        ctx.close()

        # ══════════════ B) 샘플(6개)은 기존 점 인디케이터 유지 ══════════════
        bag2 = {"console": [], "pageerror": []}
        ctx2 = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2,
                                   color_scheme="light", locale="ko-KR", has_touch=True, service_workers="block")
        pg2 = ctx2.new_page()
        attach(pg2, bag2)
        pg2.goto(base + "/", wait_until="domcontentloaded")
        pg2.wait_for_timeout(300)
        pg2.evaluate("window.DRAMA.enableSample()")
        pg2.wait_for_timeout(3200)
        sm = pg2.evaluate("""() => ({ dots: document.querySelectorAll('.flow-dots i').length, count: document.querySelectorAll('.flow-count').length, on: document.querySelectorAll('.flow-dots i.on').length, cards: document.querySelectorAll('.flow-card').length })""")
        check("v23_sample_small_keeps_dots", sm["dots"] == 6 and sm["count"] == 0 and sm["on"] == 1 and sm["cards"] == 6, sm)
        check("v23_sample_console_errors_0", len([m for m in bag2["console"] if m["type"] == "error"]) == 0, bag2["console"][:3])
        ctx2.close()

        # ══════════════ D) 서비스 워커 캐시 v2.4.1 ══════════════
        ctx3 = browser.new_context(viewport={"width": 390, "height": 844}, locale="ko-KR")
        pg3 = ctx3.new_page()
        pg3.goto(base + "/", wait_until="networkidle")
        pg3.wait_for_timeout(1500)
        pg3.reload(wait_until="networkidle")
        pg3.wait_for_timeout(1200)
        sw = pg3.evaluate("""async () => {
          const keys = await caches.keys();
          const c = await caches.open('track-deck-v2.4.1');
          const reqs = (await c.keys()).map((r) => new URL(r.url).pathname);
          const reg = await navigator.serviceWorker.getRegistration();
          return { keys, hasId3: reqs.some((p) => p.endsWith('/js/id3.js')), ctl: !!navigator.serviceWorker.controller, active: reg && reg.active ? reg.active.scriptURL : '' };
        }""")
        report["sw"] = sw
        check("v23_sw_cache_track_deck_v240", "track-deck-v2.4.1" in sw["keys"] and sw["hasId3"] and sw["ctl"], sw)
        ctx3.close()

        browser.close()

    report["ok"] = len(failures) == 0
    report["passed"] = sum(1 for c in report["checks"].values() if c["ok"])
    report["total"] = len(report["checks"])
    report["failures"] = failures
    (OUT / "qa_v23_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"ok": report["ok"], "passed": report["passed"], "total": report["total"], "failures": failures}, ensure_ascii=False))
    sys.exit(0 if report["ok"] else 1)


if __name__ == "__main__":
    main()

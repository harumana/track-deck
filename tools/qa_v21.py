#!/usr/bin/env python3
"""TRACK DECK v2.4 QA — Playwright 검증. (구 DRAMA BOX v2.1; v2.3·v2.4에서 버전 표기 갱신)

  1) 커버플로우: 표지(.flow-card) 위에서 직접 드래그/터치 스와이프 → 좌·우 카드 회전,
     스와이프 직후 작품 화면이 잘못 열리지 않음, 짧은 탭(이동 < 10px)은 정상 동작, 세로 끌기는 스와이프 아님.
     모바일(390×844, 터치 CDP 포함) + 데스크톱(1440×900)
  2) 모의 OAuth 드라이브 — 서비스 워커를 아예 막은(service_workers="block") 상황에서
     ① thumbnailLink(=s600) 우선 표시 ② 썸네일 실패 → Bearer alt=media → Blob URL ③ 썸네일 없는 작품 → 바로 Bearer
     앨범 커버가 실제로 <img>로 그려지는지(naturalWidth > 0)와 요청 헤더(Authorization: Bearer) 검증
  3) 401 응답 시 tokenFor(force)가 토큰을 실제로 갱신해 다시 받아 오는지
  4) 커버 실패(NeedsAuth) → 설정에서 '다시 연결' → 이전에 실패했던 커버가 다시 로드되는지
  5) 공개 폴더(API 키) 커버 회귀
  6) 콘솔/페이지 에러 0(기대한 리소스 4xx 제외), 가로 오버플로 0

  python3 tools/qa_v21.py     # 기본 저장: ../../downloads/track_deck_v21
  DRAMA_QA_OUT=/path python3 tools/qa_v21.py
"""
import base64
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
OUT = pathlib.Path(os.environ.get("DRAMA_QA_OUT", str(ROOT.parent.parent / "downloads" / "track_deck_v21")))
CHROMELIBS = os.environ.get("DRAMA_QA_CHROMELIBS", "/workspace/.local/chromelibs/usr/lib/x86_64-linux-gnu")
if pathlib.Path(CHROMELIBS).is_dir():
    os.environ["LD_LIBRARY_PATH"] = CHROMELIBS + ":" + os.environ.get("LD_LIBRARY_PATH", "")

os.environ.setdefault("PLAYWRIGHT_BROWSERS_PATH", os.path.expanduser("~/.cache/ms-playwright"))
if not pathlib.Path(os.environ["PLAYWRIGHT_BROWSERS_PATH"]).is_dir() and pathlib.Path("/workspace/.cache/ms-playwright").is_dir():
    os.environ["PLAYWRIGHT_BROWSERS_PATH"] = "/workspace/.cache/ms-playwright"

from playwright.sync_api import sync_playwright  # noqa: E402

FOLDER = "application/vnd.google-apps.folder"
CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Authorization, Range, Content-Type",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Expose-Headers": "*",
}


def make_png(w=96, h=96, rgb=(88, 120, 240)):
    row = b"\x00" + bytes(rgb) * w
    raw = row * h

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw))
        + chunk(b"IEND", b"")
    )


COVER_A = make_png(96, 96, (255, 140, 90))
COVER_B = make_png(96, 96, (120, 110, 240))
COVER_C = make_png(96, 96, (80, 200, 180))
COVER_PUB = make_png(96, 96, (250, 190, 60))
COVER_GOOD = make_png(96, 96, (90, 210, 120))

ROOT_FOLDER = "1QaRootFolder000000000000"
WORK_A = "1WorkFolderA000000000000"
WORK_B = "1WorkFolderB000000000000"
WORK_C = "1WorkFolderC000000000000"
COVER_ID_A = "1CoverFileA000000000000"
COVER_ID_B = "1CoverFileB000000000000"
COVER_ID_C = "1CoverFileC000000000000"
TRACK_ID_A = "1TrackFileA000000000001"
THUMB_A = "https://lh3.googleusercontent.com/drive-viewer/qaCoverA=s220"
THUMB_B = "https://lh3.googleusercontent.com/drive-viewer/qaCoverB=s220"

FOLDERS = {
    ROOT_FOLDER: [
        {"id": WORK_A, "name": "유실", "mimeType": FOLDER},
        {"id": WORK_B, "name": "해후", "mimeType": FOLDER},
        {"id": WORK_C, "name": "PASSION (패션)", "mimeType": FOLDER},
    ],
    WORK_A: [
        {"id": COVER_ID_A, "name": "cover.jpg", "mimeType": "image/jpeg", "thumbnailLink": THUMB_A},
        {"id": TRACK_ID_A, "name": "1화 - 첫 눈.mp3", "mimeType": "audio/mpeg", "size": "1000"},
    ],
    WORK_B: [
        {"id": COVER_ID_B, "name": "cover.jpg", "mimeType": "image/jpeg", "thumbnailLink": THUMB_B},
        {"id": "1TrackFileB000000000001", "name": "1화.mp3", "mimeType": "audio/mpeg", "size": "1000"},
    ],
    WORK_C: [
        {"id": COVER_ID_C, "name": "cover.jpg", "mimeType": "image/jpeg"},
        {"id": "1TrackFileC000000000001", "name": "1화.mp3", "mimeType": "audio/mpeg", "size": "1000"},
    ],
}

GIS_STUB = r"""
(() => {
  window.__qaTurns = window.__qaTurns || 0;
  const mk = () => {
    const client = {
      callback: null, error_callback: null,
      requestAccessToken(override) {
        const ov = override || {};
        const realSetTimeout = window.setTimeout.bind(window);
        realSetTimeout(() => {
          const mode = window.__qaGisMode || 'silent-ok';
          if (mode === 'silent-fail' && ov.prompt !== 'select_account') {
            if (client.error_callback) client.error_callback({ type: 'consent_required' });
            return;
          }
          const token = (ov.prompt === 'select_account') ? (window.__qaReconnectToken || 'qa-good') : (window.__qaSilentToken || 'qa-refreshed');
          if (client.callback) client.callback({ access_token: token, expires_in: 3600 });
        }, 10);
      },
    };
    return client;
  };
  window.google = { accounts: { oauth2: {
    initTokenClient: mk,
    revoke: () => {},
  } } };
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


def base_data(sources, works=None):
    return {
        "version": 2,
        "settings": {"theme": "light", "skipSec": 15, "artHidden": False, "viewMode": "flow"},
        "sources": sources,
        "works": works or {},
        "positions": {},
        "recent": [],
        "segments": [],
    }


def oauth_source(token="qa-token-1", expires_in=3600 * 1000, last_sync=None):
    now = int(time.time() * 1000)
    return {
        "id": "src_qa_oauth", "label": "QA 드라이브", "kind": "oauth", "folderId": ROOT_FOLDER,
        "apiKey": "", "email": "qa@example.com", "name": "QA", "token": token,
        "expiresAt": now + expires_in, "addedAt": now, "lastSync": now if last_sync is None else last_sync, "error": "",
    }


def scanned_work(work_id, name, cover_id, order=0):
    now = int(time.time() * 1000)
    return {
        "id": work_id, "sourceId": "src_qa_oauth", "name": name, "folderId": work_id, "order": order,
        "coverId": cover_id, "coverThumb": None,
        "tracks": [{"id": TRACK_ID_A, "name": "1화", "sub": None, "size": 1000, "duration": 600}],
        "scannedAt": now - 5000, "folderCount": 0,
    }


def attach(pg, bag):
    pg.on("console", lambda m: bag["console"].append({"type": m.type, "text": m.text}) if m.type in ("error", "warning") else None)
    pg.on("pageerror", lambda e: bag["pageerror"].append(str(e)))


def is_resource_error(msg):
    t = msg["text"]
    return ("Failed to load resource" in t) or ("net::ERR" in t)


def shot(pg, name):
    path = OUT / name
    pg.screenshot(path=str(path))
    return str(path)


def fulfill_json(route, obj, status=200):
    route.fulfill(status=status, headers={"Content-Type": "application/json", **CORS}, body=json.dumps(obj))


def fulfill_png(route, data):
    route.fulfill(status=200, headers={"Content-Type": "image/png", **CORS}, body=data)


def fulfill_401(route, msg="Invalid Credentials"):
    fulfill_json(route, {"error": {"code": 401, "message": msg}}, status=401)


def bearer(route):
    h = route.request.headers.get("authorization") or ""
    return h if h.lower().startswith("bearer ") else h


def install_mock(ctx, log, *, token_ok=lambda tok: True, file_bytes=None, folders=None, use_folders=False,
                 thumb_handler=None, about=True):
    """모의 Google Drive — googleapis / lh3 모두 가로챈다."""
    file_bytes = file_bytes or {}

    def on_google(route):
        req = route.request
        if req.method == "OPTIONS":
            route.fulfill(status=204, headers=CORS, body="")
            return
        url = req.url
        auth = req.headers.get("authorization") or ""
        token = auth[7:] if auth.lower().startswith("bearer ") else ""
        if "/drive/v3/about" in url:
            if about:
                fulfill_json(route, {"user": {"emailAddress": "qa@example.com", "displayName": "QA"}})
            else:
                fulfill_401(route)
            return
        if "/drive/v3/files?" in url and "alt=media" not in url:
            q = ""
            try:
                q = re.search(r"[?&]q=([^&]+)", url).group(1)
            except Exception:
                pass
            from urllib.parse import unquote_plus
            qd = unquote_plus(q)
            m = re.search(r"'([^']+)' in parents", qd)
            fid = m.group(1) if m else ""
            log.append({"kind": "list", "folder": fid, "token": token})
            if not token_ok(token):
                fulfill_401(route)
                return
            if use_folders:
                fulfill_json(route, {"files": folders.get(fid, [])})
            else:
                fulfill_json(route, {"files": []})
            return
        m = re.search(r"/drive/v3/files/([^/?]+)", url)
        fid = m.group(1) if m else ""
        if "alt=media" in url:
            # 공개 폴더(API 키)면 key 파라미터로
            key = re.search(r"[?&]key=([^&]+)", url)
            log.append({"kind": "media", "file": fid, "token": token, "key": key.group(1) if key else ""})
            if token:
                if not token_ok(token):
                    fulfill_401(route)
                    return
            elif key:
                if key.group(1) != "AIzaQAKEY":
                    fulfill_401(route)
                    return
            else:
                fulfill_401(route)
                return
            data = file_bytes.get(fid)
            if data:
                fulfill_png(route, data)
            else:
                route.fulfill(status=404, headers={"Content-Type": "text/plain", **CORS}, body="not found")
            return
        fulfill_json(route, {})

    def on_thumb(route):
        url = route.request.url
        log.append({"kind": "thumb", "url": url})
        if thumb_handler:
            thumb_handler(route, url)
            return
        route.fulfill(status=404, headers={"Content-Type": "text/plain", **CORS}, body="no thumb")

    ctx.route("https://www.googleapis.com/**", on_google)
    ctx.route("https://lh3.googleusercontent.com/**", on_thumb)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    httpd, base = serve(ROOT)
    report = {"ok": True, "checks": {}, "shots": [], "errors": []}
    failures = []

    def check(name, cond, detail=None):
        report["checks"][name] = {"ok": bool(cond), "detail": detail}
        if not cond:
            failures.append(name)

    with sync_playwright() as p:
        browser = p.chromium.launch()

        # ═══════════════ 1) 모바일 샘플: 표지 위 스와이프·탭 ═══════════════
        bag = {"console": [], "pageerror": []}
        ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2,
                                  color_scheme="light", locale="ko-KR", has_touch=True)
        pg = ctx.new_page()
        attach(pg, bag)
        pg.goto(base + "/", wait_until="networkidle")
        pg.wait_for_timeout(400)
        pg.evaluate("window.DRAMA.enableSample()")
        pg.wait_for_timeout(3300)

        styles = pg.evaluate("""() => {
          const st = getComputedStyle(document.querySelector('#flowStage'));
          const card = getComputedStyle(document.querySelector('.flow-card'));
          return { stageTouch: st.touchAction, stageSelect: st.userSelect, cardTouch: card.touchAction, cardSelect: card.userSelect };
        }""")
        check("v21_flow_css_touch_action", styles["stageTouch"] == "pan-y" and styles["cardTouch"] == "pan-y"
              and styles["stageSelect"] == "none" and styles["cardSelect"] == "none", styles)

        def center_box():
            return pg.evaluate("""() => { const c = document.querySelector('.flow-card.on').getBoundingClientRect();
              return { x: c.left + c.width / 2, y: c.top + c.height / 2 }; }""")

        def side_box_right():
            return pg.evaluate("""() => {
              const c = [...document.querySelectorAll('.flow-card.side')].find((el) => parseFloat(el.style.getPropertyValue('--x')) > 0);
              const r = c.getBoundingClientRect();
              const y = r.top + r.height / 2;
              // v2.5: 옆 카드가 바깥쪽으로 기울어 가운데 카드에 가려지는 부분이 생기므로
              // 실제로 그 카드가 잡히는(elementFromPoint) 보이는 지점을 찾아 쓴다
              for (let px = r.right - 3; px > r.left; px -= 3) {
                const hit = document.elementFromPoint(px, y);
                if (hit && hit.closest && hit.closest('.flow-card') === c) return { x: px, y, i: Number(c.dataset.i) };
              }
              return { x: r.right - 26, y, i: Number(c.dataset.i) };
            }""")

        def flow_state():
            return pg.evaluate("""() => ({
              idx: window.DRAMA.flowIndex,
              onI: document.querySelector('.flow-card.on')?.dataset.i,
              workOpen: !!document.querySelector('#workPage').classList.contains('open'),
              workHidden: document.querySelector('#workPage').hidden,
              workTitle: document.querySelector('#workPage .ws-hero h1')?.textContent || '',
              overflow: document.documentElement.scrollWidth - innerWidth,
            })""")

        # (a) 가운데 표지 위에서 왼쪽으로 드래그 → 다음 카드
        c = center_box()
        pg.mouse.move(c["x"], c["y"])
        pg.mouse.down()
        pg.mouse.move(c["x"] - 100, c["y"] + 2, steps=8)
        pg.mouse.up()
        pg.wait_for_timeout(650)
        s = flow_state()
        check("v21_mouse_swipe_on_center_card_left", s["idx"] == 1 and s["onI"] == "1" and not s["workOpen"], s)
        report["shots"].append(shot(pg, "01_mobile_swipe_on_center_card.png"))

        # (b) 표지 위에서 오른쪽으로 드래그 → 이전 카드
        c = center_box()
        pg.mouse.move(c["x"], c["y"])
        pg.mouse.down()
        pg.mouse.move(c["x"] + 100, c["y"], steps=8)
        pg.mouse.up()
        pg.wait_for_timeout(650)
        s = flow_state()
        check("v21_mouse_swipe_on_center_card_right", s["idx"] == 0 and s["onI"] == "0" and not s["workOpen"], s)

        # (c) 옆 표지 위에서 드래그 → 카드 회전
        sb = side_box_right()
        pg.mouse.move(sb["x"], sb["y"])
        pg.mouse.down()
        pg.mouse.move(sb["x"] - 110, sb["y"], steps=8)
        pg.mouse.up()
        pg.wait_for_timeout(650)
        s = flow_state()
        check("v21_mouse_swipe_on_side_card", s["idx"] == 1 and s["onI"] == "1" and not s["workOpen"], {**s, "side": sb})
        pg.evaluate("window.DRAMA.setFlow(0)")
        pg.wait_for_timeout(500)

        # (d) 짧은 탭(이동 < 10px) — 가운데 표지 → 작품 상세 열기
        c = center_box()
        pg.mouse.click(c["x"], c["y"])
        pg.wait_for_timeout(650)
        s = flow_state()
        check("v21_short_tap_center_opens_work", s["workOpen"] and s["workTitle"] == "유실", s)
        pg.locator('[data-act="close-work"]').click()
        pg.wait_for_timeout(650)
        pg.evaluate("window.DRAMA.setFlow(0)")
        pg.wait_for_timeout(450)

        # (e) 5px 정도 흔들린 탭 — 여전히 '짧은 탭'으로 동작
        c = center_box()
        pg.mouse.move(c["x"], c["y"])
        pg.mouse.down()
        pg.mouse.move(c["x"] + 5, c["y"] + 2, steps=2)
        pg.mouse.up()
        pg.wait_for_timeout(650)
        s = flow_state()
        check("v21_jitter_under_10px_still_tap", s["workOpen"] and s["workTitle"] == "유실", s)
        pg.locator('[data-act="close-work"]').click()
        pg.wait_for_timeout(650)
        pg.evaluate("window.DRAMA.setFlow(0)")
        pg.wait_for_timeout(450)

        # (f) 옆 표지 짧은 탭 → 그 카드가 가운데로 (작품은 안 열림)
        sb = side_box_right()
        pg.mouse.click(sb["x"], sb["y"])
        pg.wait_for_timeout(600)
        s = flow_state()
        check("v21_short_tap_side_rotates", s["idx"] == sb["i"] and not s["workOpen"], {**s, "side": sb})
        pg.evaluate("window.DRAMA.setFlow(0)")
        pg.wait_for_timeout(450)

        # (g) 세로로 끌기 → 스와이프 아님, 작품도 안 열림
        c = center_box()
        pg.mouse.move(c["x"], c["y"])
        pg.mouse.down()
        pg.mouse.move(c["x"], c["y"] + 80, steps=6)
        pg.mouse.up()
        pg.wait_for_timeout(600)
        s = flow_state()
        check("v21_vertical_drag_not_swipe_no_open", s["idx"] == 0 and not s["workOpen"], s)
        pg.wait_for_timeout(500)

        # (h) CDP 터치 스와이프 — 실제 touch 포인터 이벤트로 표지 위 스와이프
        cdp = ctx.new_cdp_session(pg)
        c = center_box()
        cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": c["x"], "y": c["y"], "id": 1}]})
        for i in range(1, 9):
            cdp.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": c["x"] - 100 * i / 8, "y": c["y"] + 1, "id": 1}]})
        cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        pg.wait_for_timeout(700)
        s = flow_state()
        check("v21_touch_swipe_on_center_card", s["idx"] == 1 and s["onI"] == "1" and not s["workOpen"], s)
        report["shots"].append(shot(pg, "02_mobile_touch_swipe_result.png"))
        pg.evaluate("window.DRAMA.setFlow(0)")
        pg.wait_for_timeout(450)

        # (i) 터치 탭 → 작품 상세 열기
        c = center_box()
        pg.touchscreen.tap(c["x"], c["y"])
        pg.wait_for_timeout(700)
        s = flow_state()
        check("v21_touch_tap_center_opens_work", s["workOpen"] and s["workTitle"] == "유실", s)
        pg.locator('[data-act="close-work"]').click()
        pg.wait_for_timeout(600)

        s = flow_state()
        check("v21_mobile_no_h_overflow", s["overflow"] <= 0, s["overflow"])
        errs = [m for m in bag["console"] if m["type"] == "error"]
        check("v21_mobile_console_errors_0", len(errs) == 0, errs[:4])
        check("v21_mobile_page_errors_0", len(bag["pageerror"]) == 0, bag["pageerror"][:3])
        ctx.close()

        # ═══════════════ 2) 모의 OAuth 드라이브 — 서비스 워커 차단 상태 ═══════════════
        bag = {"console": [], "pageerror": []}
        log = []
        ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2,
                                  color_scheme="light", locale="ko-KR", has_touch=True, service_workers="block")
        ctx.add_init_script(seed_script(base_data([oauth_source("qa-token-1")])))
        ctx.add_init_script(GIS_STUB)

        def thumb_handler(route, url):
            if "qaCoverA" in url:
                fulfill_png(route, COVER_A)
            elif "qaCoverB" in url:
                route.fulfill(status=403, headers={"Content-Type": "text/plain", **CORS}, body="forbidden")
            else:
                route.fulfill(status=404, headers={"Content-Type": "text/plain", **CORS}, body="no")

        install_mock(ctx, log, token_ok=lambda t: t == "qa-token-1", use_folders=True, folders=FOLDERS,
                     file_bytes={COVER_ID_A: COVER_A, COVER_ID_B: COVER_B, COVER_ID_C: COVER_C},
                     thumb_handler=thumb_handler)
        pg = ctx.new_page()
        attach(pg, bag)
        pg.goto(base + "/", wait_until="domcontentloaded")
        try:
            pg.wait_for_function("""() => {
              const cards = [...document.querySelectorAll('.flow-card')];
              if (cards.length < 3) return false;
              const imgs = cards.map((c) => c.querySelector('img')).filter(Boolean);
              return imgs.length >= 3 && imgs.every((i) => i.complete && i.naturalWidth > 0);
            }""", timeout=20000)
        except Exception as e:
            report["s2_wait_error"] = str(e)[:300]
        pg.wait_for_timeout(500)

        s2 = pg.evaluate("""async () => {
          const cards = [...document.querySelectorAll('.flow-card')];
          const covers = cards.map((c) => {
            const img = c.querySelector('img');
            const cover = c.querySelector('.cover');
            return {
              name: c.getAttribute('aria-label'),
              img: !!img,
              src: img ? (img.getAttribute('src') || '').slice(0, 40) : '',
              isBlob: !!img && (img.getAttribute('src') || '').startsWith('blob:'),
              complete: img ? img.complete : false,
              naturalWidth: img ? img.naturalWidth : 0,
              broken: !!(cover && cover.classList.contains('cover-broken')),
              typo: c.querySelector('.cover-name b')?.textContent || '',
            };
          });
          const rows = [...document.querySelectorAll('.workitem')].map((r) => {
            const img = r.querySelector('img');
            return { title: r.querySelector('.wi-title')?.textContent, img: !!img, naturalWidth: img ? img.naturalWidth : 0 };
          });
          const works = window.DRAMA.store.works.map((w) => ({ name: w.name, coverId: w.coverId, coverThumb: w.coverThumb }));
          let sw = null;
          try { const regs = await navigator.serviceWorker.getRegistrations(); sw = { controller: !!navigator.serviceWorker.controller, regs: regs.length }; } catch (e) { sw = { err: String(e) }; }
          return { cards: covers, rows, works, sw, overflow: document.documentElement.scrollWidth - innerWidth };
        }""")
        report["oauth_mock"] = s2
        works = {w["name"]: w for w in s2["works"]}
        check("v21_oauth_sw_blocked_no_controller", s2["sw"] and s2["sw"]["controller"] is False and s2["sw"]["regs"] == 0, s2["sw"])
        check("v21_oauth_scan_saves_hires_coverThumb",
              works.get("유실", {}).get("coverThumb") == THUMB_A.replace("=s220", "=s600")
              and works.get("해후", {}).get("coverThumb") == THUMB_B.replace("=s220", "=s600")
              and works.get("PASSION (패션)", {}).get("coverThumb") is None, works)
        check("v21_oauth_covers_drawn_img_naturalwidth",
              len(s2["cards"]) == 3 and all(c["img"] and c["complete"] and c["naturalWidth"] > 0 for c in s2["cards"]), s2["cards"])
        check("v21_oauth_list_rows_covers_drawn",
              len(s2["rows"]) == 3 and all(r["img"] and r["naturalWidth"] > 0 for r in s2["rows"]), s2["rows"])
        check("v21_oauth_no_h_overflow", s2["overflow"] <= 0, s2["overflow"])
        report["shots"].append(shot(pg, "03_oauth_covers_sw_blocked.png"))

        thumbs = [e["url"] for e in log if e["kind"] == "thumb"]
        media = [e for e in log if e["kind"] == "media"]
        media_by = {}
        for e in media:
            media_by.setdefault(e["file"], []).append(e["token"])
        check("v21_oauth_thumb_tried_first_A",
              any("qaCoverA=s600" in u for u in thumbs) and COVER_ID_A not in media_by, {"thumbs": thumbs, "media": media_by})
        check("v21_oauth_thumb_fail_falls_back_to_bearer_blob_B",
              any("qaCoverB=s600" in u for u in thumbs) and media_by.get(COVER_ID_B) == ["qa-token-1"], media_by)
        check("v21_oauth_no_thumb_goes_direct_bearer_C",
              not any("qaCoverC" in u for u in thumbs) and media_by.get(COVER_ID_C) == ["qa-token-1"], media_by)

        errs = [m for m in bag["console"] if m["type"] == "error"]
        unexpected = [m for m in errs if not is_resource_error(m)]
        check("v21_oauth_no_unexpected_console_errors", len(unexpected) == 0, unexpected[:4])
        check("v21_oauth_resource_errors_only_thumb403",
              all("403" in m["text"] or "Failed to load resource" in m["text"] for m in errs) and len(errs) <= 4, errs[:5])
        check("v21_oauth_page_errors_0", len(bag["pageerror"]) == 0, bag["pageerror"][:3])
        ctx.close()

        # ═══════════════ 3) 401 → tokenFor(force) 자동 갱신 후 커버 재요청 ═══════════════
        bag = {"console": [], "pageerror": []}
        log = []
        ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2,
                                  color_scheme="light", locale="ko-KR", service_workers="block")
        works_seed = {WORK_A: scanned_work(WORK_A, "유실", COVER_ID_A)}
        ctx.add_init_script(seed_script(base_data([oauth_source("qa-stale")], works_seed)))
        ctx.add_init_script(GIS_STUB)
        install_mock(ctx, log, token_ok=lambda t: t == "qa-refreshed",
                     file_bytes={COVER_ID_A: COVER_GOOD})
        pg = ctx.new_page()
        attach(pg, bag)
        pg.goto(base + "/", wait_until="domcontentloaded")
        try:
            pg.wait_for_function("""() => {
              const img = document.querySelector('.flow-card img');
              return !!img && img.complete && img.naturalWidth > 0;
            }""", timeout=15000)
        except Exception as e:
            report["s3_wait_error"] = str(e)[:300]
        s3 = pg.evaluate("""() => ({
          token: window.DRAMA.store.sources[0].token,
          img: (() => { const i = document.querySelector('.flow-card img'); return i ? { nw: i.naturalWidth, blob: (i.getAttribute('src') || '').startsWith('blob:') } : null; })(),
        })""")
        report["s3_401_refresh"] = {"state": s3, "log": log}
        media = [e for e in log if e["kind"] == "media"]
        check("v21_401_retries_with_refreshed_token",
              s3["token"] == "qa-refreshed" and s3["img"] and s3["img"]["nw"] > 0 and s3["img"]["blob"]
              and [m["token"] for m in media][:2] == ["qa-stale", "qa-refreshed"], {"state": s3, "media": media})
        check("v21_401_no_page_errors", len(bag["pageerror"]) == 0, bag["pageerror"][:3])
        report["shots"].append(shot(pg, "04_oauth_401_refreshed_cover.png"))
        ctx.close()

        # ═══════════════ 4) 커버 실패 → 다시 연결 → 이전에 실패한 커버 재로드 ═══════════════
        bag = {"console": [], "pageerror": []}
        log = []
        ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2,
                                  color_scheme="light", locale="ko-KR", service_workers="block")
        ctx.add_init_script(seed_script(base_data([oauth_source("qa-bad")], {WORK_A: scanned_work(WORK_A, "유실", COVER_ID_A)})))
        ctx.add_init_script("window.__qaGisMode = 'silent-fail'; window.__qaReconnectToken = 'qa-good';\n" + GIS_STUB)
        install_mock(ctx, log, token_ok=lambda t: t == "qa-good", use_folders=True, folders=FOLDERS,
                     file_bytes={COVER_ID_A: COVER_GOOD, COVER_ID_B: COVER_B, COVER_ID_C: COVER_C})
        pg = ctx.new_page()
        attach(pg, bag)
        pg.goto(base + "/", wait_until="domcontentloaded")
        pg.wait_for_timeout(1800)
        before = pg.evaluate("""() => ({
          broken: document.querySelectorAll('.cover-broken').length,
          imgNw: document.querySelector('.flow-card img')?.naturalWidth || 0,
          token: window.DRAMA.store.sources[0].token,
          coverStillInDom: !!document.querySelector('.flow-card .cover img'),
        })""")
        check("v21_cover_fail_marks_broken_keeps_img",
              before["broken"] >= 1 and before["imgNw"] == 0 and before["coverStillInDom"], before)
        report["shots"].append(shot(pg, "05_oauth_cover_failed_broken.png"))

        pg.locator('.tab[data-tab="settings"]').click()
        pg.wait_for_timeout(450)
        pg.locator('[data-act="src-reconnect"]').first.click()
        try:
            pg.wait_for_function("() => window.DRAMA.store.sources[0].token === 'qa-good'", timeout=8000)
        except Exception as e:
            report["s4_reconnect_wait_error"] = str(e)[:300]
        pg.wait_for_timeout(600)
        pg.locator('.tab[data-tab="library"]').click()
        try:
            pg.wait_for_function("""() => {
              const img = document.querySelector('.flow-card img');
              return !!img && img.complete && img.naturalWidth > 0;
            }""", timeout=10000)
        except Exception as e:
            report["s4_cover_wait_error"] = str(e)[:300]
        pg.wait_for_timeout(400)
        after = pg.evaluate("""() => ({
          token: window.DRAMA.store.sources[0].token,
          broken: document.querySelectorAll('.cover-broken').length,
          imgNw: document.querySelector('.flow-card img')?.naturalWidth || 0,
          blob: (document.querySelector('.flow-card img')?.getAttribute('src') || '').startsWith('blob:'),
        })""")
        report["s4_reconnect"] = {"before": before, "after": after, "log": log}
        check("v21_reconnect_reloads_failed_cover",
              after["token"] == "qa-good" and after["imgNw"] > 0 and after["blob"] and after["broken"] == 0, after)
        check("v21_reconnect_no_page_errors", len(bag["pageerror"]) == 0, bag["pageerror"][:3])
        report["shots"].append(shot(pg, "06_oauth_reconnect_cover_restored.png"))
        ctx.close()

        # ═══════════════ 5) 공개 폴더(API 키) 커버 회귀 ═══════════════
        bag = {"console": [], "pageerror": []}
        log = []
        ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2,
                                  color_scheme="light", locale="ko-KR")
        now = int(time.time() * 1000)
        pub_src = {"id": "src_qa_pub", "label": "공개 폴더", "kind": "public", "folderId": ROOT_FOLDER,
                   "apiKey": "AIzaQAKEY", "email": "", "name": "", "token": "", "expiresAt": 0,
                   "addedAt": now, "lastSync": now, "error": ""}
        pub_work = {"id": WORK_A, "sourceId": "src_qa_pub", "name": "공개 작품", "folderId": WORK_A, "order": 0,
                    "coverId": "1CoverPub0000000000000", "coverThumb": None,
                    "tracks": [{"id": TRACK_ID_A, "name": "1화", "sub": None, "size": 1000, "duration": 600}],
                    "scannedAt": now - 5000, "folderCount": 0}
        ctx.add_init_script(seed_script(base_data([pub_src], {WORK_A: pub_work})))
        install_mock(ctx, log, file_bytes={"1CoverPub0000000000000": COVER_PUB})
        pg = ctx.new_page()
        attach(pg, bag)
        pg.goto(base + "/", wait_until="domcontentloaded")
        try:
            pg.wait_for_function("""() => {
              const img = document.querySelector('.flow-card img');
              return !!img && img.complete && img.naturalWidth > 0;
            }""", timeout=12000)
        except Exception as e:
            report["s5_wait_error"] = str(e)[:300]
        s5 = pg.evaluate("""() => { const img = document.querySelector('.flow-card img'); return { nw: img?.naturalWidth || 0, src: img?.getAttribute('src') || '' }; }""")
        check("v21_public_cover_loads", s5["nw"] > 0 and "key=AIzaQAKEY" in s5["src"] and "alt=media" in s5["src"], s5)
        check("v21_public_no_console_errors", len([m for m in bag["console"] if m["type"] == "error"]) == 0, bag["console"][:3])
        ctx.close()

        # ═══════════════ 6) 데스크톱 1440×900 ═══════════════
        bag = {"console": [], "pageerror": []}
        ctx = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1,
                                  color_scheme="light", locale="ko-KR")
        pg = ctx.new_page()
        attach(pg, bag)
        pg.goto(base + "/", wait_until="networkidle")
        pg.wait_for_timeout(400)
        pg.evaluate("window.DRAMA.enableSample()")
        pg.wait_for_timeout(3300)
        c = pg.evaluate("""() => { const r = document.querySelector('.flow-card.on').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }""")
        pg.mouse.move(c["x"], c["y"])
        pg.mouse.down()
        pg.mouse.move(c["x"] - 110, c["y"], steps=8)
        pg.mouse.up()
        pg.wait_for_timeout(650)
        d = pg.evaluate("""() => ({
          idx: window.DRAMA.flowIndex,
          workOpen: !!document.querySelector('#workPage').classList.contains('open'),
          overflow: document.documentElement.scrollWidth - innerWidth,
          appW: document.querySelector('.app').getBoundingClientRect().width,
        })""")
        check("v21_desktop_swipe_on_card", d["idx"] == 1 and not d["workOpen"], d)
        check("v21_desktop_no_h_overflow", d["overflow"] <= 0 and d["appW"] <= 561, d)
        errs = [m for m in bag["console"] if m["type"] == "error"]
        check("v21_desktop_console_errors_0", len(errs) == 0, errs[:4])
        check("v21_desktop_page_errors_0", len(bag["pageerror"]) == 0, bag["pageerror"][:3])
        report["shots"].append(shot(pg, "07_desktop_1440_home_v21.png"))
        ctx.close()

        browser.close()

    httpd.shutdown()
    report["ok"] = len(failures) == 0
    report["failures"] = failures
    (OUT / "qa_v21_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({
        "ok": report["ok"],
        "failures": failures,
        "checks": len(report["checks"]),
        "passed": sum(1 for c in report["checks"].values() if c["ok"]),
        "shots": [s for s in report["shots"] if not pathlib.Path(s).name.startswith("_")],
    }, ensure_ascii=False, indent=2))
    if failures:
        for f in failures:
            print("FAIL:", f, json.dumps(report["checks"][f].get("detail"), ensure_ascii=False)[:500])
    sys.exit(0 if report["ok"] else 1)


if __name__ == "__main__":
    main()

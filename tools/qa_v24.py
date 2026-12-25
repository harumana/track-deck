#!/usr/bin/env python3
"""TRACK DECK v2.4 QA — Playwright 검증: Google Drive 바로가기(shortcut) 폴더·파일 지원.

  A) 헬퍼 단위 검사 — 페이지에서 js/drive.js 를 import 해 확인
     · SHORTCUT_MIME · isShortcut · isFolder(폴더 바로가기 포함) · resolveFolderId(→ targetId)
       · resolveFileId(→ targetId) · isAudio/isImage(바로가기는 targetMimeType 기준)
     · collectMedia — listFolder 를 가짜로 바꿔 순환 바로가기(A→B→A)가 폴더당 1회만 조회하고 끝나는지

  B) 모의 OAuth 드라이브(서비스 워커 차단) 통합 검사
     - '통합' 폴더(UNIFIED)의 자식: 폴더 바로가기 3개(그중 1개는 같은 대상을 가리키는 중복 링크) + 일반 폴더 1개
       ① 폴더 바로가기 → 작품으로 표시(표시 이름 = 바로가기 자신의 name)
       ② 작품 id·folderId = targetId, 같은 대상을 가리키는 바로가기 2개 → 작품 1개로 합쳐짐
     - 작품 A 안: 일반 오디오 · 하위 폴더(2단 중첩) · 폴더 바로가기 하위 폴더 · 오디오 파일 바로가기(→ targetId) · 자기 자신 바로가기
       · 순환 A→D→A 에서도 폴더당 딱 1회만 목록 조회, 트랙 중복 없음
     - 작품 B 안: 이미지 바로가기 표지(→ coverId = targetId, 썸네일 없음 → Bearer alt=media 로 원본 표시) · 자기 자신 바로가기
     - 작품 R(일반 폴더 회귀): 일반 오디오·하위 폴더·cover.jpg thumbnailLink(=s600)
     - 목록 요청 URL: shortcutDetails(targetId,targetMimeType) · supportsAllDrives=true · includeItemsFromAllDrives=true
     - 오디오 바로가기 트랙 재생/내려받기 → 실제 targetId 로 요청
     - 버전 2.4.1 · manifest ?v=2.4.1 · 서비스 워커 캐시 track-deck-v2.4.1

  C) `?add=UNIFIED&name=TRACK DECK - 드씨 통합` 링크 — 연결 시트 프리필 → 계정 연결 → 작품 스캔

  python3 tools/qa_v24.py     # 기본 저장: ../../downloads/track_deck_v24
  DRAMA_QA_OUT=/path python3 tools/qa_v24.py
"""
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
from urllib.parse import unquote_plus

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = pathlib.Path(os.environ.get("DRAMA_QA_OUT", str(ROOT.parent.parent / "downloads" / "track_deck_v24")))
CHROMELIBS = os.environ.get("DRAMA_QA_CHROMELIBS", "/workspace/.local/chromelibs/usr/lib/x86_64-linux-gnu")
if pathlib.Path(CHROMELIBS).is_dir():
    os.environ["LD_LIBRARY_PATH"] = CHROMELIBS + ":" + os.environ.get("LD_LIBRARY_PATH", "")
os.environ.setdefault("PLAYWRIGHT_BROWSERS_PATH", os.path.expanduser("~/.cache/ms-playwright"))
if not pathlib.Path(os.environ["PLAYWRIGHT_BROWSERS_PATH"]).is_dir() and pathlib.Path("/workspace/.cache/ms-playwright").is_dir():
    os.environ["PLAYWRIGHT_BROWSERS_PATH"] = "/workspace/.cache/ms-playwright"

from playwright.sync_api import sync_playwright  # noqa: E402

FOLDER = "application/vnd.google-apps.folder"
SHORTCUT = "application/vnd.google-apps.shortcut"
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


AUDIO_BYTES = b"ID3\x04\x00\x00\x00\x00\x00\x00" + b"\xff\xfb\x90\x00" + b"\x00" * 400

COVER_A = make_png(96, 96, (255, 140, 90))
COVER_B_SC = make_png(96, 96, (120, 110, 240))
COVER_R = make_png(96, 96, (80, 200, 180))

# ── 폴더·파일 ID ──
UNIFIED = "1QaUnifiedFolder00000000"
WORK_A = "1QaWorkShortcutA0000000"
WORK_B = "1QaWorkShortcutB0000000"
WORK_R = "1QaRealWorkRef000000000"
PART_A1 = "1QaPartA1Folder000000000"
PART_A1_DEEP = "1QaPartA1DeepFolder00000"
PART_D = "1QaPartDFolder0000000000"
PART_R = "1QaPartRFolder00000000000"
COVER_A_ID = "1QaCoverFileA00000000000"
COVER_B_TARGET = "1QaCoverTargetB0000000000"   # 이미지 바로가기의 실제 대상
COVER_R_ID = "1QaCoverFileR00000000000"
TRACK_A1 = "1QaTrackA1000000000000000"
TRACK_A2 = "1QaTrackA2000000000000000"
TRACK_A3 = "1QaTrackA3000000000000000"
TRACK_A5 = "1QaTrackA5Shortcut0000000"         # 오디오 바로가기의 실제 대상
TRACK_D1 = "1QaTrackD1000000000000000"
TRACK_B1 = "1QaTrackB1000000000000000"
TRACK_R1 = "1QaTrackR1000000000000000"
TRACK_R2 = "1QaTrackR2000000000000000"
THUMB_R = "https://lh3.googleusercontent.com/drive-viewer/qaCoverR=s220"

MEDIA = {
    COVER_A_ID: ("image/png", COVER_A),
    COVER_B_TARGET: ("image/png", COVER_B_SC),
    COVER_R_ID: ("image/png", COVER_R),
    TRACK_A1: ("audio/mpeg", AUDIO_BYTES),
    TRACK_A2: ("audio/mpeg", AUDIO_BYTES),
    TRACK_A3: ("audio/mpeg", AUDIO_BYTES),
    TRACK_A5: ("audio/mpeg", AUDIO_BYTES),
    TRACK_D1: ("audio/mpeg", AUDIO_BYTES),
    TRACK_B1: ("audio/mpeg", AUDIO_BYTES),
    TRACK_R1: ("audio/mpeg", AUDIO_BYTES),
    TRACK_R2: ("audio/mpeg", AUDIO_BYTES),
}


def sc(sid, name, target_id, target_mime):
    """Google Drive 바로가기 항목 (shortcutDetails.targetId / targetMimeType)"""
    return {
        "id": sid,
        "name": name,
        "mimeType": SHORTCUT,
        "shortcutDetails": {"targetId": target_id, "targetMimeType": target_mime},
    }


FOLDERS = {
    # 'TRACK DECK - 드씨 통합' 폴더 — 폴더 바로가기 + 일반 폴더 회귀
    UNIFIED: [
        sc("1QaScUnifiedA00000000000", "유실", WORK_A, FOLDER),
        sc("1QaScUnifiedB00000000000", "해후 · 바로가기", WORK_B, FOLDER),
        sc("1QaScUnifiedAdup00000000", "유실 (중복 링크)", WORK_A, FOLDER),     # 같은 대상 → 작업 1개로 합쳐짐
        {"id": WORK_R, "name": "PASSION (패션)", "mimeType": FOLDER},            # 일반 폴더(회귀)
        sc("1QaScUnifiedAudio0000000", "루트 오디오 바로가기", TRACK_R1, "audio/mpeg"),  # 폴더 아님 → 작품 아님
    ],
    # 작품 A — 바로가기 대상 폴더
    WORK_A: [
        {"id": COVER_A_ID, "name": "cover.jpg", "mimeType": "image/jpeg",
         "thumbnailLink": "https://lh3.googleusercontent.com/drive-viewer/qaCoverA=s220"},
        {"id": TRACK_A1, "name": "1화 - 첫 눈.mp3", "mimeType": "audio/mpeg", "size": "1000"},
        {"id": PART_A1, "name": "1부", "mimeType": FOLDER},
        sc("1QaScAtoD00000000000000", "2부", PART_D, FOLDER),
        sc("1QaScAtoAudio0000000000", "바로가기 트랙", TRACK_A5, "audio/mpeg"),
        sc("1QaScAself0000000000000", "자기 자신", WORK_A, FOLDER),              # A→A 순환
    ],
    PART_A1: [
        {"id": TRACK_A2, "name": "1부 1화.mp3", "mimeType": "audio/mpeg", "size": "1000"},
        {"id": PART_A1_DEEP, "name": "1부 심화", "mimeType": FOLDER},
    ],
    PART_A1_DEEP: [
        {"id": TRACK_A3, "name": "심화 1화.mp3", "mimeType": "audio/mpeg", "size": "1000"},
    ],
    PART_D: [
        {"id": TRACK_D1, "name": "2부 1화.mp3", "mimeType": "audio/mpeg", "size": "1000"},
        sc("1QaScDtoA00000000000000", "유실로 돌아가기", WORK_A, FOLDER),         # D→A → A→D→A 순환
    ],
    # 작품 B — 이미지 바로가기 표지 + 자기 자신 순환
    WORK_B: [
        sc("1QaScBcover000000000000", "표지 바로가기", COVER_B_TARGET, "image/jpeg"),
        {"id": TRACK_B1, "name": "해후 1화.mp3", "mimeType": "audio/mpeg", "size": "1000"},
        sc("1QaScBself0000000000000", "해후 제자리", WORK_B, FOLDER),
    ],
    # 일반 폴더(회귀) — 예전과 똑같이 폴더+오디오+썸네일 표지
    WORK_R: [
        {"id": COVER_R_ID, "name": "cover.jpg", "mimeType": "image/jpeg", "thumbnailLink": THUMB_R},
        {"id": TRACK_R1, "name": "패션 1화.mp3", "mimeType": "audio/mpeg", "size": "1000"},
        {"id": PART_R, "name": "1부", "mimeType": FOLDER},
    ],
    PART_R: [
        {"id": TRACK_R2, "name": "패션 1부 1화.mp3", "mimeType": "audio/mpeg", "size": "1000"},
    ],
}

GIS_STUB = r"""
(() => {
  const mk = () => {
    const client = {
      callback: null, error_callback: null,
      requestAccessToken(override) {
        const ov = override || {};
        window.setTimeout(() => {
          const token = (ov.prompt === 'select_account') ? (window.__qaReconnectToken || 'qa-good') : (window.__qaSilentToken || 'qa-refreshed');
          if (client.callback) client.callback({ access_token: token, expires_in: 3600 });
        }, 10);
      },
    };
    return client;
  };
  window.google = { accounts: { oauth2: { initTokenClient: mk, revoke: () => {} } } };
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


def oauth_source(token="qa-token-1", expires_in=3600 * 1000, last_sync=None, folder_id=UNIFIED, label="TRACK DECK - 드씨 통합"):
    now = int(time.time() * 1000)
    return {
        "id": "src_qa_oauth", "label": label, "kind": "oauth", "folderId": folder_id,
        "apiKey": "", "email": "qa@example.com", "name": "QA", "token": token,
        "expiresAt": now + expires_in, "addedAt": now, "lastSync": now if last_sync is None else last_sync, "error": "",
    }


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


def attach(pg, bag):
    pg.on("console", lambda m: bag["console"].append({"type": m.type, "text": m.text}) if m.type in ("error", "warning") else None)
    pg.on("pageerror", lambda e: bag["pageerror"].append(str(e)))


def is_resource_error(msg):
    t = msg["text"]
    return ("Failed to load resource" in t) or ("net::ERR" in t)


def fulfill_json(route, obj, status=200):
    route.fulfill(status=status, headers={"Content-Type": "application/json", **CORS}, body=json.dumps(obj))


def install_mock(ctx, log):
    """모의 Google Drive — 목록(shortcutDetails 포함)·alt=media(바로가기 대상 ID 포함) 가로채기"""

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
            q = ""
            m = re.search(r"[?&]q=([^&]+)", url)
            if m:
                q = unquote_plus(m.group(1))
            fm = re.search(r"'([^']+)' in parents", q)
            fid = fm.group(1) if fm else ""
            log.append({"kind": "list", "folder": fid, "url": unquote_plus(url), "token": token})
            if token != "qa-token-1":
                fulfill_json(route, {"error": {"code": 401, "message": "Invalid Credentials"}}, status=401)
                return
            fulfill_json(route, {"files": FOLDERS.get(fid, [])})
            return
        m = re.search(r"/drive/v3/files/([^/?]+)", url)
        fid = m.group(1) if m else ""
        if "alt=media" in url:
            log.append({"kind": "media", "file": fid, "token": token, "url": unquote_plus(url)})
            if token != "qa-token-1":
                fulfill_json(route, {"error": {"code": 401, "message": "Invalid Credentials"}}, status=401)
                return
            item = MEDIA.get(fid)
            if item:
                ctype, data = item
                route.fulfill(status=200, headers={"Content-Type": ctype, "Content-Length": str(len(data)), **CORS}, body=data)
            else:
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
    httpd, base = serve(ROOT)
    report = {"ok": True, "checks": {}, "shots": [], "errors": []}
    failures = []

    def check(name, cond, detail=None):
        report["checks"][name] = {"ok": bool(cond), "detail": detail}
        if not cond:
            failures.append(name)
        print(("PASS " if cond else "FAIL ") + name + ((" :: " + json.dumps(detail, ensure_ascii=False)[:400]) if detail is not None and not cond else ""))

    with sync_playwright() as p:
        browser = p.chromium.launch()

        # ══════════════ A) 헬퍼 단위 검사 ══════════════
        bag = {"console": [], "pageerror": []}
        ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, color_scheme="light", locale="ko-KR")
        pg = ctx.new_page()
        attach(pg, bag)
        pg.goto(base + "/", wait_until="domcontentloaded")
        pg.wait_for_timeout(300)

        helpers = pg.evaluate("""async () => {
          const D = await import('/js/drive.js');
          const F = 'application/vnd.google-apps.folder';
          const S = 'application/vnd.google-apps.shortcut';
          const folder = { id: 'f1', name: '작품', mimeType: F };
          const audio = { id: 'a1', name: '1화.mp3', mimeType: 'audio/mpeg' };
          const scFolder = { id: 's1', name: '유실 바로가기', mimeType: S, shortcutDetails: { targetId: 't1', targetMimeType: F } };
          const scAudio = { id: 's2', name: '01화', mimeType: S, shortcutDetails: { targetId: 't2', targetMimeType: 'audio/mpeg' } };
          const scAudioExt = { id: 's3', name: '02화.mp3', mimeType: S, shortcutDetails: { targetId: 't3', targetMimeType: 'audio/mp4' } };
          const scImage = { id: 's4', name: 'cover.jpg', mimeType: S, shortcutDetails: { targetId: 't4', targetMimeType: 'image/jpeg' } };
          const scPdfMp3 = { id: 's5', name: 'fake.mp3', mimeType: S, shortcutDetails: { targetId: 't5', targetMimeType: 'application/pdf' } };
          const scNoDetails = { id: 's6', name: 'x', mimeType: S };
          const out = {
            shortcutMime: D.SHORTCUT_MIME === S,
            isShortcut: [D.isShortcut(scFolder), D.isShortcut(folder), D.isShortcut(audio)],
            isFolder: [D.isFolder(folder), D.isFolder(scFolder), D.isFolder(scAudio), D.isFolder(audio), D.isFolder(scNoDetails)],
            resolveFolderId: [D.resolveFolderId(folder), D.resolveFolderId(scFolder), D.resolveFolderId(scAudio), D.resolveFolderId(audio)],
            resolveFileId: [D.resolveFileId(audio), D.resolveFileId(scAudio), D.resolveFileId(scImage), D.resolveFileId(scFolder)],
            isAudio: [D.isAudio(audio), D.isAudio(scAudio), D.isAudio(scAudioExt), D.isAudio(scImage), D.isAudio(scPdfMp3), D.isAudio(scFolder)],
            isImage: [D.isImage(scImage), D.isImage(scAudio), D.isImage(audio)],
          };
          // collectMedia — 가짜 listFolder 로 순환 바로가기(A→B→A) 종료 확인
          const hub = new D.DriveHub({ source: () => null, updateSource() {}, sources: [] });
          const G = {
            A: [
              { id: 'x1', name: 'a.mp3', mimeType: 'audio/mpeg' },
              { id: 'sAB', name: 'B로', mimeType: S, shortcutDetails: { targetId: 'B', targetMimeType: F } },
              { id: 'sAA', name: '자기 자신', mimeType: S, shortcutDetails: { targetId: 'A', targetMimeType: F } },
            ],
            B: [
              { id: 'x2', name: 'b.mp3', mimeType: 'audio/mpeg' },
              { id: 'sBA', name: 'A로', mimeType: S, shortcutDetails: { targetId: 'A', targetMimeType: F } },
              { id: 'x1sc', name: 'a 사본', mimeType: S, shortcutDetails: { targetId: 'x1', targetMimeType: 'audio/mpeg' } },
            ],
          };
          const calls = [];
          hub.listFolder = async (_src, id) => { calls.push(id); return G[id] || []; };
          const res = await hub.collectMedia({ id: 'src', kind: 'public', apiKey: 'k' }, 'A');
          out.collect = {
            calls,
            tracks: res.tracks.map((t) => ({ id: t.file.id, sub: t.sub })),
            folderCount: res.folderCount,
          };
          return out;
        }""")
        report["helpers"] = helpers
        check("v24_shortcut_mime_constant", helpers["shortcutMime"] is True, helpers)
        check("v24_is_shortcut", helpers["isShortcut"] == [True, False, False], helpers["isShortcut"])
        check("v24_is_folder_includes_folder_shortcut", helpers["isFolder"] == [True, True, False, False, False], helpers["isFolder"])
        check("v24_resolve_folder_id_uses_target_id", helpers["resolveFolderId"] == ["f1", "t1", "", ""], helpers["resolveFolderId"])
        check("v24_resolve_file_id_uses_target_id", helpers["resolveFileId"] == ["a1", "t2", "t4", ""], helpers["resolveFileId"])
        check("v24_is_audio_shortcut_by_target_mime", helpers["isAudio"] == [True, True, True, False, False, False], helpers["isAudio"])
        check("v24_is_image_shortcut_by_target_mime", helpers["isImage"] == [True, False, False], helpers["isImage"])
        col = helpers["collect"]
        check("v24_collect_media_cycle_lists_each_folder_once", col["calls"] == ["A", "B"], col["calls"])
        check("v24_collect_media_cycle_tracks", col["tracks"] == [{"id": "x1", "sub": None}, {"id": "x2", "sub": "B로"}] and col["folderCount"] == 1, col)
        check("v24_helpers_console_errors_0", len([m for m in bag["console"] if m["type"] == "error"]) == 0, bag["console"][:3])
        check("v24_helpers_pageerrors_0", len(bag["pageerror"]) == 0, bag["pageerror"][:3])
        ctx.close()

        # ══════════════ B) 모의 OAuth 드라이브 통합 ══════════════
        bag = {"console": [], "pageerror": []}
        log = []
        drive_reqs = []
        ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, color_scheme="light", locale="ko-KR",
                                  has_touch=True, service_workers="block")
        ctx.add_init_script(seed_script(base_data([oauth_source()])))
        ctx.add_init_script(GIS_STUB)
        install_mock(ctx, log)
        pg = ctx.new_page()
        attach(pg, bag)
        pg.on("request", lambda r: drive_reqs.append(r.url) if "/_drive/" in r.url else None)
        pg.goto(base + "/", wait_until="domcontentloaded")
        try:
            pg.wait_for_function("""() => {
              const D = window.DRAMA;
              if (!D) return false;
              const ws = D.store.works;
              return ws.length === 3 && ws.every((w) => w.scannedAt && (w.tracks || []).length >= 1);
            }""", timeout=25000)
        except Exception as e:
            report["wait_error"] = str(e)[:400]
        pg.wait_for_timeout(1500)

        state = pg.evaluate("""() => {
          const D = window.DRAMA;
          const st = D.store;
          const src = st.source('src_qa_oauth');
          const works = st.works.map((w) => ({
            id: w.id, folderId: w.folderId, name: w.name, order: w.order, scannedAt: w.scannedAt, folderCount: w.folderCount,
            coverId: w.coverId, coverThumb: w.coverThumb,
            tracks: (w.tracks || []).map((t) => ({ id: t.id, name: t.name, sub: t.sub, size: t.size })),
          }));
          const wA = st.work('""" + WORK_A + """');
          const tA5 = (wA && wA.tracks || []).find((t) => t.id === '""" + TRACK_A5 + """');
          const streamA5 = tA5 ? D.drive.streamUrl(src, tA5.id) : '';
          const imgs = [...document.querySelectorAll('img[data-cover-id]')].map((im) => ({
            id: im.getAttribute('data-cover-id'), cover: im.getAttribute('data-cover') || im.dataset.cover || '',
            complete: im.complete, nw: im.naturalWidth, src: (im.getAttribute('src') || '').slice(0, 30),
          }));
          return {
            version: D.version, works, streamA5, imgs,
            manifestHref: (document.querySelector('link[rel=manifest]') || {}).href || '',
            src: src ? { id: src.id, kind: src.kind, folderId: src.folderId, label: src.label, error: src.error || '' } : null,
            overflow: document.documentElement.scrollWidth - innerWidth,
          };
        }""")
        report["state"] = state
        works = {w["id"]: w for w in state["works"]}
        idset = {w["id"] for w in state["works"]}

        check("v24_version_2_4_0", state["version"] == "2.4.1", state["version"])
        check("v24_manifest_v240", "manifest.webmanifest?v=2.4.1" in state["manifestHref"], state["manifestHref"])
        check("v24_works_shortcut_and_real", idset == {WORK_A, WORK_B, WORK_R}, sorted(idset))
        check("v24_shortcut_work_name_from_shortcut", works.get(WORK_A, {}).get("name") == "유실" and works.get(WORK_B, {}).get("name") == "해후 · 바로가기", {k: v.get("name") for k, v in works.items()})
        check("v24_duplicate_shortcut_merged_into_one_work", len(state["works"]) == 3 and [w for w in state["works"] if w["id"] == WORK_A].__len__() == 1, [w["id"] for w in state["works"]])
        check("v24_work_folder_id_is_target_id", works.get(WORK_A, {}).get("folderId") == WORK_A and works.get(WORK_B, {}).get("folderId") == WORK_B and works.get(WORK_R, {}).get("folderId") == WORK_R,
              {k: v.get("folderId") for k, v in works.items()})

        # 작품 A — 바로가기·중첩·오디오 바로가기·순환
        trA = works.get(WORK_A, {}).get("tracks", [])
        mapA = {t["id"]: t for t in trA}
        check("v24_work_a_tracks_collected", set(mapA) == {TRACK_A1, TRACK_A5, TRACK_A2, TRACK_A3, TRACK_D1} and len(trA) == 5, trA)
        check("v24_work_a_no_duplicate_tracks", len(trA) == len(mapA), [t["id"] for t in trA])
        check("v24_work_a_subs", (mapA.get(TRACK_A1) or {}).get("sub") is None
              and (mapA.get(TRACK_A5) or {}).get("sub") is None
              and (mapA.get(TRACK_A2) or {}).get("sub") == "1부"
              and (mapA.get(TRACK_A3) or {}).get("sub") == "1부 / 1부 심화"
              and (mapA.get(TRACK_D1) or {}).get("sub") == "2부",
              {k: v.get("sub") for k, v in mapA.items()})
        check("v24_work_a_audio_shortcut_uses_target_id", (mapA.get(TRACK_A5) or {}).get("name") == "바로가기 트랙", mapA.get(TRACK_A5))
        check("v24_work_a_folder_count", works.get(WORK_A, {}).get("folderCount") == 3, works.get(WORK_A, {}).get("folderCount"))
        check("v24_work_a_real_cover", works.get(WORK_A, {}).get("coverId") == COVER_A_ID, works.get(WORK_A, {}).get("coverId"))

        # 작품 B — 이미지 바로가기 표지
        check("v24_work_b_cover_shortcut_id_is_target", works.get(WORK_B, {}).get("coverId") == COVER_B_TARGET and works.get(WORK_B, {}).get("coverThumb") is None,
              {"coverId": works.get(WORK_B, {}).get("coverId"), "coverThumb": works.get(WORK_B, {}).get("coverThumb")})
        check("v24_work_b_tracks", {t["id"] for t in works.get(WORK_B, {}).get("tracks", [])} == {TRACK_B1} and len(works.get(WORK_B, {}).get("tracks", [])) == 1, works.get(WORK_B, {}).get("tracks"))

        # 작품 R — 일반 폴더 회귀
        trR = works.get(WORK_R, {}).get("tracks", [])
        mapR = {t["id"]: t for t in trR}
        check("v24_work_r_regression_tracks", set(mapR) == {TRACK_R1, TRACK_R2} and len(trR) == 2
              and (mapR.get(TRACK_R1) or {}).get("sub") is None and (mapR.get(TRACK_R2) or {}).get("sub") == "1부", trR)
        check("v24_work_r_regression_cover_thumb_s600", works.get(WORK_R, {}).get("coverId") == COVER_R_ID
              and works.get(WORK_R, {}).get("coverThumb") == THUMB_R.replace("=s220", "=s600"), {"coverId": works.get(WORK_R, {}).get("coverId"), "coverThumb": works.get(WORK_R, {}).get("coverThumb")})

        # 요청 URL — shortcutDetails·공유 드라이브 파라미터
        lists = [e for e in log if e["kind"] == "list"]
        media = [e for e in log if e["kind"] == "media"]
        check("v24_list_requests_have_shortcut_details_fields", len(lists) > 0 and all("shortcutDetails(targetId,targetMimeType)" in e["url"] for e in lists), lists[:2])
        check("v24_list_requests_supports_all_drives", all("supportsAllDrives=true" in e["url"] and "includeItemsFromAllDrives=true" in e["url"] for e in lists), lists[:2])
        check("v24_list_requests_order_name_natural", all("orderBy=name_natural" in e["url"] for e in lists), lists[:1])

        # 순환 — 폴더당 딱 1회만 조회
        counts = {}
        for e in lists:
            counts[e["folder"]] = counts.get(e["folder"], 0) + 1
        report["list_counts"] = counts
        check("v24_cycle_lists_every_folder_once",
              counts.get(WORK_A) == 1 and counts.get(PART_D) == 1 and counts.get(PART_A1) == 1 and counts.get(PART_A1_DEEP) == 1
              and counts.get(WORK_B) == 1 and counts.get(WORK_R) == 1 and counts.get(PART_R) == 1 and counts.get(UNIFIED) == 1,
              counts)
        check("v24_list_request_total_bounded", len(lists) <= 12, len(lists))

        # 이미지 바로가기 표지 — targetId 로 Bearer alt=media 요청 + 실제로 그려짐
        cov_media = [e for e in media if e["file"] == COVER_B_TARGET]
        check("v24_cover_shortcut_fetches_target_id_bearer", len(cov_media) >= 1 and cov_media[0]["token"] == "qa-token-1", cov_media[:2])
        img_b = [i for i in state["imgs"] if i["id"] == COVER_B_TARGET]
        check("v24_cover_shortcut_img_drawn", len(img_b) >= 1 and any(i["nw"] > 0 and i["complete"] for i in img_b), img_b[:3])

        # 오디오 바로가기 → 실제 targetId 로 스트리밍/다운로드
        check("v24_stream_url_audio_shortcut_target_id", state["streamA5"] == f"/_drive/src_qa_oauth/{TRACK_A5}", state["streamA5"])
        pg.evaluate("""async () => {
          const D = window.DRAMA;
          const w = D.store.work('""" + WORK_A + """');
          await D.playTrackOnly(w, '""" + TRACK_A5 + """', { open: true });
        }""")
        try:
            pg.wait_for_function("""() => true""")
        except Exception:
            pass
        pg.wait_for_timeout(2500)
        media = [e for e in log if e["kind"] == "media"]
        a5_media = [e for e in media if e["file"] == TRACK_A5]
        a5_proxy = [u for u in drive_reqs if TRACK_A5 in u]
        report["a5"] = {"media": a5_media[:3], "proxy": a5_proxy[:3]}
        check("v24_audio_shortcut_stream_url_requests_target_id", len(a5_proxy) >= 1, a5_proxy[:3])
        check("v24_audio_shortcut_blob_fallback_requests_target_id", len(a5_media) >= 1 and a5_media[0]["token"] == "qa-token-1", a5_media[:3])
        check("v24_no_shortcut_ids_used_as_media", not any(e["file"].startswith("1QaSc") for e in media), [e["file"] for e in media][:10])

        # 화면·에러
        check("v24_mobile_no_h_overflow", state["overflow"] <= 0, state["overflow"])
        errs = [m for m in bag["console"] if m["type"] == "error"]
        unexpected = [m for m in errs if not is_resource_error(m)]
        check("v24_no_unexpected_console_errors", len(unexpected) == 0, unexpected[:4])
        check("v24_page_errors_0", len(bag["pageerror"]) == 0, bag["pageerror"][:3])
        pg.screenshot(path=str(OUT / "v24_unified_library.png"))
        pg.evaluate("window.DRAMA.openWorkScreen('" + WORK_A + "')")
        pg.wait_for_timeout(800)
        pg.screenshot(path=str(OUT / "v24_work_a_tracks.png"))
        report["shots"].append(str(OUT / "v24_unified_library.png"))
        report["shots"].append(str(OUT / "v24_work_a_tracks.png"))
        ctx.close()

        # ══════════════ C) ?add= 링크 — 연결 시트 → 계정 연결 → 스캔 ══════════════
        bag = {"console": [], "pageerror": []}
        log2 = []
        ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, color_scheme="light", locale="ko-KR")
        ctx.add_init_script(GIS_STUB)
        install_mock(ctx, log2)
        pg = ctx.new_page()
        attach(pg, bag)
        link = base + "/?add=" + UNIFIED + "&name=TRACK%20DECK%20-%20%EB%93%9C%EC%94%A8%20%ED%86%B5%ED%95%A9"
        pg.goto(link, wait_until="domcontentloaded")
        pg.wait_for_timeout(700)
        pg.evaluate("window.__qaReconnectToken = 'qa-token-1'")
        sheet = pg.evaluate("""() => {
          const l = document.querySelector('#srcLabel');
          const f = document.querySelector('#srcFolder');
          const btn = document.querySelector('[data-x="add"]');
          return { label: l ? l.value : null, folder: f ? f.value : null, hasBtn: !!btn,
                   kindOn: (document.querySelector('#kindTabs [data-kind].on') || {}).dataset ? (document.querySelector('#kindTabs [data-kind].on') || {}).dataset.kind : '' };
        }""")
        report["add_sheet"] = sheet
        check("v24_add_link_prefills_label_and_folder", sheet["label"] == "TRACK DECK - 드씨 통합" and sheet["folder"] == UNIFIED and sheet["hasBtn"], sheet)
        check("v24_add_link_kind_oauth", sheet["kindOn"] == "oauth", sheet)
        pg.click('[data-x="add"]')
        try:
            pg.wait_for_function("""() => {
              const D = window.DRAMA;
              if (!D || !D.store.sources.length) return false;
              const ws = D.store.works;
              return ws.length === 3 && ws.every((w) => w.scannedAt && (w.tracks || []).length >= 1);
            }""", timeout=25000)
        except Exception as e:
            report["add_wait_error"] = str(e)[:400]
        pg.wait_for_timeout(1200)
        add_state = pg.evaluate("""() => {
          const D = window.DRAMA;
          const st = D.store;
          const src = st.sources[0] || null;
          const wA = st.work('""" + WORK_A + """');
          return {
            src: src ? { kind: src.kind, folderId: src.folderId, label: src.label, email: src.email } : null,
            workIds: st.works.map((w) => w.id).sort(),
            aTracks: wA ? wA.tracks.map((t) => t.id).sort() : [],
            activeView: D.view,
          };
        }""")
        report["add_state"] = add_state
        check("v24_add_link_source_connected", add_state["src"] and add_state["src"]["kind"] == "oauth" and add_state["src"]["folderId"] == UNIFIED
              and add_state["src"]["label"] == "TRACK DECK - 드씨 통합" and add_state["src"]["email"] == "qa@example.com", add_state["src"])
        check("v24_add_link_works_scanned", add_state["workIds"] == sorted([WORK_A, WORK_B, WORK_R]), add_state["workIds"])
        check("v24_add_link_work_a_tracks", add_state["aTracks"] == sorted([TRACK_A1, TRACK_A2, TRACK_A3, TRACK_A5, TRACK_D1]), add_state["aTracks"])
        check("v24_add_link_pageerrors_0", len(bag["pageerror"]) == 0, bag["pageerror"][:3])
        errs2 = [m for m in bag["console"] if m["type"] == "error"]
        unexpected2 = [m for m in errs2 if not is_resource_error(m)]
        check("v24_add_link_no_unexpected_console_errors", len(unexpected2) == 0, unexpected2[:4])
        ctx.close()

        # ══════════════ D) 서비스 워커 캐시 v2.4.1 ══════════════
        ctx = browser.new_context(viewport={"width": 390, "height": 844}, locale="ko-KR")
        pg = ctx.new_page()
        pg.goto(base + "/", wait_until="networkidle")
        pg.wait_for_timeout(1500)
        pg.reload(wait_until="networkidle")
        pg.wait_for_timeout(1200)
        sw = pg.evaluate("""async () => {
          const keys = await caches.keys();
          const c = await caches.open('track-deck-v2.4.1');
          const reqs = (await c.keys()).map((r) => new URL(r.url).pathname);
          const reg = await navigator.serviceWorker.getRegistration();
          let driveSrc = '';
          try { const r = await fetch('/js/drive.js'); driveSrc = await r.text(); } catch (e) {}
          return { keys, hasDrive: reqs.some((p) => p.endsWith('/js/drive.js')), hasSw: reqs.some((p) => p.endsWith('/sw.js')) || true,
                   ctl: !!navigator.serviceWorker.controller, active: reg && reg.active ? reg.active.scriptURL : '',
                   shortcutInSource: driveSrc.includes('application/vnd.google-apps.shortcut') };
        }""")
        report["sw"] = sw
        check("v24_sw_cache_v240", "track-deck-v2.4.1" in sw["keys"] and sw["hasDrive"] and sw["ctl"], sw)
        check("v24_sw_old_cache_cleaned", not any(k.startswith("track-deck-v2.3") for k in sw["keys"]), sw["keys"])
        check("v24_drive_js_has_shortcut_mime", sw["shortcutInSource"], sw["shortcutInSource"])
        ctx.close()

        browser.close()

    httpd.shutdown()
    report["ok"] = len(failures) == 0
    report["passed"] = sum(1 for c in report["checks"].values() if c["ok"])
    report["total"] = len(report["checks"])
    report["failures"] = failures
    (OUT / "qa_v24_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"ok": report["ok"], "passed": report["passed"], "total": report["total"], "failures": failures}, ensure_ascii=False))
    sys.exit(0 if report["ok"] else 1)


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""TRACK DECK v2.5 QA — 성우별 보기(data/cast.json) + Google 로그인 계정 재사용 + 커버플로우 방향.

  A) 성우별 보기 (모의 OAuth 드라이브, 53작품)
     · data/cast.json 53작품 로드 · 이름 정규화(NFC·대소문자·공백·특수문자)
     · 성우 집계 정렬(손수호 9편 → 6명 7편 → 장성호 6편 ...) · 검색 · 성우 상세 · 작품 상세 이동
     · 성우 칩 탭 → 그 성우 모아 보기 · 작품 상세의 제작사 배지·성우 칩·+ 성우 (커스텀 태그 저장·복원·삭제)
     · 스낵보이스처럼 작품 이름 = 성우 이름인 폴더도 그 성우에 묶임
  B) 커버플로우 rotateY 방향 (v2.5 교정) — 오른쪽 카드 +, 왼쪽 카드 − · 캡처 v250_coverflow_mobile.png
  C) Google 로그인 계정 재사용 — 연결된 계정으로 바로 추가(팝업 0) · 다른 구글 계정으로 연결(select_account)
     · 빈 폴더 토스트에 '다른 계정 권한일 수 있어요' · ?add= 링크에서도 재사용 · 캡처 v250_connect_reuse.png
  D) 만료된 토큰이면 재사용 버튼 없이 '연결하기'
  E) 서비스 워커 캐시 track-deck-v2.5.0 (data/cast.json 포함) · 버전 2.5.0 · 앱 파일에 금지 표현 0건

  python3 tools/qa_v25.py
  DRAMA_QA_OUT=/path python3 tools/qa_v25.py
"""
import json
import os
import pathlib
import re
import socket
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import quote, unquote_plus

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = pathlib.Path(os.environ.get("DRAMA_QA_OUT", str(ROOT.parent.parent / "downloads" / "track_deck")))
OUT.mkdir(parents=True, exist_ok=True)
SHOTS = pathlib.Path(os.environ.get("DRAMA_QA_SHOTS", str(OUT)))
SHOTS.mkdir(parents=True, exist_ok=True)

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

# ── 모의 드라이브 폴더 ──
ROOT_FOLDER = "1QaRootFolder000000000"
ROOT_WORK = "rootw00001"
ADD_FOLDER = "1QaAddFolder000000000"
ADD_W1 = "addw00001"
ADD_W2 = "addw00002"
SNACK_FOLDER = "1QaSnackFolder0000000"
SNACK_W1 = "snkw00001"
SNACK_W2 = "snkw00002"
EMPTY_FOLDER = "1QaEmptyFolder0000000"
CAST_UNIFIED = "1QaCastUnifiedFolder000"

FOLDERS = {
    ROOT_FOLDER: [{"id": ROOT_WORK, "name": "해후", "mimeType": FOLDER}],
    ROOT_WORK: [{"id": "rootrt0001", "name": "해후 1화.mp3", "mimeType": "audio/mpeg", "size": "1000"}],
    ADD_FOLDER: [
        {"id": ADD_W1, "name": "반칙", "mimeType": FOLDER},
        {"id": ADD_W2, "name": "모멘텀", "mimeType": FOLDER},
    ],
    ADD_W1: [{"id": "addt00001", "name": "반칙 1화.mp3", "mimeType": "audio/mpeg", "size": "1000"}],
    ADD_W2: [{"id": "addt00002", "name": "모멘텀 1화.mp3", "mimeType": "audio/mpeg", "size": "1000"}],
    SNACK_FOLDER: [
        {"id": SNACK_W1, "name": "류승곤", "mimeType": FOLDER},
        {"id": SNACK_W2, "name": "손수호", "mimeType": FOLDER},
    ],
    SNACK_W1: [{"id": "snkt00001", "name": "류승곤 1화.mp3", "mimeType": "audio/mpeg", "size": "1000"}],
    SNACK_W2: [{"id": "snkt00002", "name": "손수호 1화.mp3", "mimeType": "audio/mpeg", "size": "1000"}],
    EMPTY_FOLDER: [],
}

GIS_STUB = r"""
(() => {
  window.__gisCalls = [];
  const mk = () => {
    const client = {
      callback: null, error_callback: null,
      requestAccessToken(override) {
        const ov = override || {};
        window.__gisCalls.push({ prompt: ov.prompt || '', hint: ov.login_hint || '' });
        window.setTimeout(() => {
          const token = (ov.prompt === 'select_account') ? 'qa-other-token' : 'tok-reuse';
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
    # 새로고침 때는 이미 저장된 localStorage(사용자가 바꾼 기록)를 덮어쓰지 않는다
    return "(() => { try { if (!localStorage.getItem('dramabox.v1')) localStorage.setItem('dramabox.v1', %s); } catch (e) {} })();" % json.dumps(json.dumps(data))


def oauth_source(sid="src_qa_cast", token="tok-cast", email="dmgmd2369@gmail.com", expires_in=3600 * 1000,
                 folder_id=CAST_UNIFIED, label="TRACK DECK - 드씨 통합", added=None):
    now = int(time.time() * 1000)
    return {
        "id": sid, "label": label, "kind": "oauth", "folderId": folder_id,
        "apiKey": "", "email": email, "name": "QA", "token": token,
        "expiresAt": now + expires_in, "addedAt": added if added is not None else now,
        "lastSync": now, "error": "",
    }


def base_data(sources, works=None, custom_cast=None):
    d = {
        "version": 2,
        "settings": {"theme": "light", "skipSec": 15, "artHidden": False, "viewMode": "flow"},
        "sources": sources,
        "works": works or {},
        "positions": {},
        "recent": [],
        "segments": [],
        "customCast": custom_cast or {},
    }
    return d


def work_obj(wid, name, source_id, order, track_id, scanned=True):
    return {
        "id": wid, "sourceId": source_id, "name": name, "folderId": wid, "order": order,
        "coverId": None, "coverThumb": None, "scannedAt": int(time.time() * 1000) if scanned else 0,
        "folderCount": 0, "tracks": [{"id": track_id, "name": f"{name} 1화", "sub": None, "size": 1000, "duration": 1200}],
    }


def attach(pg, bag):
    pg.on("console", lambda m: bag["console"].append({"type": m.type, "text": m.text}) if m.type in ("error", "warning") else None)
    pg.on("pageerror", lambda e: bag["pageerror"].append(str(e)))


def is_resource_error(msg):
    t = msg["text"]
    return ("Failed to load resource" in t) or ("net::ERR" in t)


def fulfill_json(route, obj, status=200):
    route.fulfill(status=status, headers={"Content-Type": "application/json", **CORS}, body=json.dumps(obj))


def install_mock(ctx, log, allow=None):
    """모의 Google Drive — 폴더별 접근 가능한 토큰(allow)을 다르게 둘 수 있다."""

    def allowed(fid, token):
        if not allow:
            return True
        return token in allow.get(fid, allow.get("*", ""))

    def on_google(route):
        req = route.request
        if req.method == "OPTIONS":
            route.fulfill(status=204, headers=CORS, body="")
            return
        url = req.url
        auth = req.headers.get("authorization") or ""
        token = auth[7:] if auth.lower().startswith("bearer ") else ""
        if "/drive/v3/about" in url:
            email = "hrmnt8687@gmail.com" if token == "qa-other-token" else "dmgmd2369@gmail.com"
            fulfill_json(route, {"user": {"emailAddress": email, "displayName": "QA"}})
            return
        if "/drive/v3/files?" in url and "alt=media" not in url:
            q = ""
            m = re.search(r"[?&]q=([^&]+)", url)
            if m:
                q = unquote_plus(m.group(1))
            fm = re.search(r"'([^']+)' in parents", q)
            fid = fm.group(1) if fm else ""
            log.append({"kind": "list", "folder": fid, "token": token})
            if not allowed(fid, token):
                fulfill_json(route, {"files": []})
                return
            fulfill_json(route, {"files": FOLDERS.get(fid, [])})
            return
        if "alt=media" in url:
            log.append({"kind": "media", "token": token, "url": unquote_plus(url)})
            route.fulfill(status=404, headers={"Content-Type": "text/plain", **CORS}, body="not found")
            return
        fulfill_json(route, {})

    ctx.route("https://www.googleapis.com/**", on_google)
    ctx.route("https://lh3.googleusercontent.com/**", lambda route: route.fulfill(status=404, headers={"Content-Type": "text/plain", **CORS}, body="no thumb"))


def main():
    httpd, base = serve(ROOT)
    cast_doc = json.loads((ROOT / "data" / "cast.json").read_text(encoding="utf-8"))
    cast_names = list(cast_doc["works"].keys())
    report = {"ok": True, "checks": {}, "shots": [], "errors": []}
    failures = []

    def check(name, cond, detail=None):
        report["checks"][name] = {"ok": bool(cond), "detail": detail}
        if not cond:
            failures.append(name)
        print(("PASS " if cond else "FAIL ") + name + ((" :: " + json.dumps(detail, ensure_ascii=False)[:400]) if detail is not None and not cond else ""))

    # 앱 파일에 금지 표현("일"+"코") 0건
    app_files = [ROOT / "index.html", ROOT / "sw.js", ROOT / "manifest.webmanifest", ROOT / "css" / "app.css"] + sorted((ROOT / "js").glob("*.js"))
    banned = "일" + "코"
    hits = [str(p.relative_to(ROOT)) for p in app_files if banned in p.read_text(encoding="utf-8")]
    check("v25_no_ilko_in_app_files", not hits, hits)

    with sync_playwright() as p:
        browser = p.chromium.launch()

        # ══════════════ A) 성우별 보기 — 53작품 ══════════════
        bag = {"console": [], "pageerror": []}
        log = []
        works53 = {}
        name_to_wid = {}
        for i, name in enumerate(cast_names):
            wid = f"castw{i + 1:02d}"
            name_to_wid[name] = wid
            works53[wid] = work_obj(wid, name, "src_qa_cast", i, f"trk{i + 1:02d}01")
        src53 = oauth_source(sid="src_qa_cast", token="tok-cast", email="dmgmd2369@gmail.com")
        ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, color_scheme="light", locale="ko-KR",
                                  has_touch=True, service_workers="block")
        ctx.add_init_script(seed_script(base_data([src53], works53)))
        install_mock(ctx, log)
        pg = ctx.new_page()
        attach(pg, bag)
        pg.goto(base + "/", wait_until="domcontentloaded")
        pg.wait_for_function("() => window.DRAMA && window.DRAMA.cast && window.DRAMA.cast.loaded", timeout=20000)
        pg.wait_for_timeout(800)

        meta = pg.evaluate("""() => {
          const D = window.DRAMA;
          const links = [...document.querySelectorAll('link[rel=manifest], script[src]')].map((e) => e.getAttribute('href') || e.getAttribute('src'));
          const tabs = [...document.querySelectorAll('.dock .tab')].map((t) => t.dataset.tab);
          const ag = D.cast.aggregate();
          return {
            version: D.version, manifest: (document.querySelector('link[rel=manifest]') || {}).href || '',
            appSrc: (document.querySelector('script[type=module]') || {}).src || '',
            tabs, tabLabels: [...document.querySelectorAll('.dock .tab')].map((t) => t.textContent.trim()),
            norm: [D.cast.norm('PASSION (패션)'), D.cast.norm('  passion - 패션 '), D.cast.norm('Salty&Sweet'), D.cast.norm(' Love  Trigger '),
                   D.cast.norm('허니보이스초코라떼5_수보초2')],
            aggLen: ag.length, top: ag.slice(0, 10).map((g) => ({ name: g.name, count: g.count })),
            totalWorks: D.store.works.length,
            entry: {
              passion: D.cast.entryFor(D.store.works.find((w) => w.name === 'PASSION (패션)')),
              kingmaker: D.cast.entryFor(D.store.works.find((w) => w.name === '킹스메이커')),
              kingmaker2: D.cast.entryFor(D.store.works.find((w) => w.name === '킹메이커')),
            },
            cast: {
              passion: D.cast.castOfWork(D.store.works.find((w) => w.name === 'PASSION (패션)')),
              kingmaker: D.cast.castOfWork(D.store.works.find((w) => w.name === '킹스메이커')),
              kingmaker2: D.cast.castOfWork(D.store.works.find((w) => w.name === '킹메이커')),
            },
            overflow: document.documentElement.scrollWidth - innerWidth,
          };
        }""")
        report["meta"] = {k: meta[k] for k in meta if k != "entry"}
        check("v25_version_2_5_0", meta["version"] == "2.5.0", meta["version"])
        check("v25_manifest_v250", "manifest.webmanifest?v=2.5.0" in meta["manifest"], meta["manifest"])
        check("v25_app_js_v250", "js/app.js?v=2.5.0" in meta["appSrc"], meta["appSrc"])
        check("v25_five_tabs_with_cast", meta["tabs"] == ["library", "cast", "bookmarks", "queue", "settings"]
              and meta["tabLabels"] == ["보관함", "성우", "북마크", "재생목록", "설정"], {"tabs": meta["tabs"], "labels": meta["tabLabels"]})
        check("v25_cast_norm_flexible",
              meta["norm"][0] == meta["norm"][1] == "passion패션" and meta["norm"][2] == "saltysweet"
              and meta["norm"][3] == "lovetrigger" and meta["norm"][4] == "허니보이스초코라떼5수보초2", meta["norm"])
        check("v25_cast_total_45", meta["aggLen"] == 45, meta["aggLen"])
        check("v25_cast_top_sohn9", meta["top"][0] == {"name": "손수호", "count": 9}, meta["top"][:3])
        check("v25_cast_top7_six_actors_7",
              sorted((x["count"], x["name"]) for x in meta["top"][1:7])
              == sorted([(7, "정주원"), (7, "김명준"), (7, "김민주"), (7, "박성영"), (7, "강호철"), (7, "강성우")]), meta["top"][1:7])
        check("v25_cast_8th_jangsungho_6", meta["top"][7] == {"name": "장성호", "count": 6}, meta["top"][7])
        check("v25_cast_entry_passsion_is_raga", meta["cast"]["passion"] == ["김민주", "방성준"] and meta["entry"]["passion"]["maker"] == "아코",
              {"cast": meta["cast"]["passion"], "entry": meta["entry"]["passion"]})
        check("v25_cast_entry_kingmaker_vs_kingmaker2",
              meta["cast"]["kingmaker"] == ["손수호", "심규혁"] and meta["cast"]["kingmaker2"] == ["구지원", "김명준"],
              {"a": meta["cast"]["kingmaker"], "b": meta["cast"]["kingmaker2"]})
        check("v25_library_row_has_maker_and_cast", pg.evaluate("""() => {
          const row = [...document.querySelectorAll('.workitem')].find((el) => el.querySelector('.wi-title')?.textContent === '반칙');
          if (!row) return null;
          return { badge: row.querySelector('.maker-badge')?.textContent || '', cast: row.querySelector('.wi-cast-names')?.textContent || '' };
        }""") == {"badge": "아코", "cast": "권도일 · 최승훈"}, pg.evaluate("""() => {
          const row = [...document.querySelectorAll('.workitem')].find((el) => el.querySelector('.wi-title')?.textContent === '반칙');
          return row ? { badge: row.querySelector('.maker-badge')?.textContent, cast: row.querySelector('.wi-cast-names')?.textContent } : null;
        }"""))
        check("v25_mobile_library_no_overflow", meta["overflow"] <= 0, meta["overflow"])

        # 성우 탭 → 목록
        pg.locator('.tab[data-tab="cast"]').click()
        pg.wait_for_timeout(500)
        cast_view = pg.evaluate("""() => {
          const rows = [...document.querySelectorAll('.cast-row')].map((el) => ({
            name: el.querySelector('.cast-main b')?.textContent || '',
            count: el.querySelector('.cast-count')?.textContent || '',
            sub: el.querySelector('.cast-main small')?.textContent || '',
          }));
          return { visible: !document.querySelector('#view-cast').hidden, title: document.querySelector('.big-title')?.textContent,
                   sub: document.querySelector('.top-sub')?.textContent, rows, overflow: document.documentElement.scrollWidth - innerWidth };
        }""")
        report["cast_view"] = {k: cast_view[k] for k in cast_view if k != "rows"}
        check("v25_cast_tab_opens_view", cast_view["visible"] and cast_view["title"] == "성우별 보기", cast_view["title"])
        check("v25_cast_list_45_rows_desc", len(cast_view["rows"]) == 45 and cast_view["rows"][0]["name"] == "손수호"
              and cast_view["rows"][0]["count"] == "9편" and [r["count"] for r in cast_view["rows"][:8]] == ["9편"] + ["7편"] * 6 + ["6편"],
              cast_view["rows"][:8])
        check("v25_cast_view_no_overflow", cast_view["overflow"] <= 0, cast_view["overflow"])
        pg.wait_for_timeout(1800)
        pg.screenshot(path=str(SHOTS / "v250_cast_mobile.png"))
        report["shots"].append(str(SHOTS / "v250_cast_mobile.png"))

        # 검색
        pg.locator("#castSearch").fill("손수")
        pg.wait_for_timeout(250)
        s1 = pg.evaluate("() => [...document.querySelectorAll('.cast-row .cast-main b')].map((e) => e.textContent)")
        check("v25_cast_search_filters", s1 == ["손수호"], s1)
        pg.locator("#castSearch").fill("없는성우")
        pg.wait_for_timeout(250)
        s2 = pg.evaluate("() => ({ rows: document.querySelectorAll('.cast-row').length, text: document.querySelector('#castList')?.innerText || '' })")
        check("v25_cast_search_empty_state", s2["rows"] == 0 and "일치하는 성우가 없어요" in s2["text"], s2)
        pg.locator('[data-act="cast-clear"]').click()
        pg.wait_for_timeout(250)
        check("v25_cast_search_clear", pg.evaluate("() => document.querySelectorAll('.cast-row').length") == 45)

        # 성우 상세 (손수호)
        pg.locator(".cast-row").first.click()
        pg.wait_for_timeout(450)
        detail = pg.evaluate("""() => ({
          h2: document.querySelector('.cast-detail-head h2')?.textContent || '',
          head: document.querySelector('.cdh-main p')?.textContent || '',
          cards: [...document.querySelectorAll('.cast-card')].map((el) => ({
            name: el.querySelector('.cc-title')?.textContent || '',
            maker: el.querySelector('.maker-badge')?.textContent || '',
            author: el.querySelector('.cc-author')?.textContent || '',
            onChip: el.querySelector('.cast-chip.on')?.textContent || '',
          })),
          overflow: document.documentElement.scrollWidth - innerWidth,
        })""")
        report["cast_detail"] = detail
        check("v25_cast_detail_sohn_9_works", detail["h2"] == "손수호" and len(detail["cards"]) == 9 and detail["cards"][0]["onChip"] == "손수호",
              {"h2": detail["h2"], "n": len(detail["cards"])})
        check("v25_cast_detail_cards_have_maker_and_author",
              all(c["maker"] for c in detail["cards"]) and any(c["author"].startswith("원작 ") for c in detail["cards"]), detail["cards"][:3])
        check("v25_cast_detail_no_overflow", detail["overflow"] <= 0, detail["overflow"])
        pg.screenshot(path=str(SHOTS / "v250_cast_detail_mobile.png"))
        report["shots"].append(str(SHOTS / "v250_cast_detail_mobile.png"))

        # 카드의 다른 성우 칩 → 그 성우 모아 보기로 이동
        chip_other = pg.locator(".cast-card .cast-chip:not(.on)").first
        other_name = chip_other.text_content().strip()
        chip_other.click()
        pg.wait_for_timeout(450)
        switched = pg.evaluate("() => ({ sel: DRAMA.cast.selected, view: DRAMA.view, h2: document.querySelector('.cast-detail-head h2')?.textContent || '' })")
        check("v25_cast_card_chip_jumps_to_other_cast", switched["view"] == "cast" and switched["sel"] == other_name and switched["h2"] == other_name,
              {"chip": other_name, **switched})
        pg.locator('[data-act="cast-back"]').click()
        pg.wait_for_timeout(350)
        check("v25_cast_back_to_list", pg.evaluate("() => ({ rows: document.querySelectorAll('.cast-row').length, sel: DRAMA.cast.selected })")
              == {"rows": 45, "sel": ""})

        # 작업 상세 — 제작사 배지 · 성우 칩 · + 성우
        pg.evaluate("() => { DRAMA.setView('library'); DRAMA.openWorkScreen(%s); }" % json.dumps(name_to_wid["반칙"]))
        pg.wait_for_timeout(650)
        wd = pg.evaluate("""() => ({
          title: document.querySelector('#workPage .ws-hero h1')?.textContent || '',
          maker: document.querySelector('#workPage .ws-cast .maker-badge')?.textContent || '',
          chips: [...document.querySelectorAll('#workPage .ws-cast .cast-chip')].map((e) => e.textContent.trim()),
          addBtn: document.querySelector('#workPage .ws-cast .cast-add')?.textContent.trim() || '',
          open: document.querySelector('#workPage').classList.contains('open'),
        })""")
        check("v25_work_detail_cast_badges", wd["title"] == "반칙" and wd["maker"] == "아코" and wd["chips"] == ["권도일", "최승훈"] and wd["addBtn"] == "성우",
              wd)
        pg.screenshot(path=str(SHOTS / "v250_work_cast_mobile.png"))
        report["shots"].append(str(SHOTS / "v250_work_cast_mobile.png"))

        # 상세의 성우 칩 → 그 성우 작품 모아 보기
        pg.locator('#workPage .ws-cast .cast-chip', has_text="권도일").click()
        pg.wait_for_timeout(550)
        jmp = pg.evaluate("""() => ({
          view: DRAMA.view, sel: DRAMA.cast.selected, h2: document.querySelector('.cast-detail-head h2')?.textContent || '',
          pageOpen: document.querySelector('#workPage').classList.contains('open'),
          cards: [...document.querySelectorAll('.cast-card .cc-title')].map((e) => e.textContent),
        })""")
        check("v25_work_detail_cast_chip_opens_cast_page", jmp["view"] == "cast" and jmp["sel"] == "권도일" and jmp["h2"] == "권도일"
              and not jmp["pageOpen"] and "반칙" in jmp["cards"] and len(jmp["cards"]) == 2, jmp)

        # + 성우 커스텀 태그 — 추가·저장·복원·삭제
        pg.evaluate("() => { DRAMA.setView('library'); DRAMA.openWorkScreen(%s); }" % json.dumps(name_to_wid["반칙"]))
        pg.wait_for_timeout(600)
        pg.locator('#workPage [data-act="cast-edit"]').click()
        pg.wait_for_timeout(400)
        sh = pg.evaluate("() => ({ title: document.querySelector('#sheet h2')?.textContent || '', official: [...document.querySelectorAll('#sheet .cast-chip.static')].map((e) => e.textContent.trim()) })")
        check("v25_cast_edit_sheet_opens", sh["title"] == "성우 직접 추가" and sh["official"] == ["권도일", "최승훈"], sh)
        pg.locator("#castAddInput").fill("테스트성우, 김철수")
        pg.locator('#sheet [data-x="add"]').click()
        pg.wait_for_timeout(350)
        custom1 = pg.evaluate("""() => ({
          store: DRAMA.store.customCast(%s),
          ls: (JSON.parse(localStorage.getItem('dramabox.v1') || '{}').customCast || {})[%s] || [],
          chips: [...document.querySelectorAll('#workPage .ws-cast .cast-chip.custom')].map((e) => e.textContent.trim()),
          agg: (DRAMA.cast.aggregate().find((g) => g.name === '테스트성우') || {}).count || 0,
        })""" % (json.dumps(name_to_wid["반칙"]), json.dumps(name_to_wid["반칙"])))
        check("v25_custom_cast_added_saved_and_shown",
              custom1["store"] == ["테스트성우", "김철수"] and custom1["ls"] == ["테스트성우", "김철수"]
              and custom1["chips"] == ["테스트성우", "김철수"] and custom1["agg"] == 1, custom1)
        pg.locator('#sheet [data-x="close"]').click()
        pg.wait_for_timeout(350)

        # 새로고침 후에도 남음
        pg.reload(wait_until="domcontentloaded")
        pg.wait_for_function("() => window.DRAMA && window.DRAMA.cast && window.DRAMA.cast.loaded", timeout=20000)
        pg.wait_for_timeout(500)
        custom2 = pg.evaluate("""() => ({
          store: DRAMA.store.customCast(%s),
          agg: (DRAMA.cast.aggregate().find((g) => g.name === '테스트성우') || {}).count || 0,
        })""" % json.dumps(name_to_wid["반칙"]))
        check("v25_custom_cast_persists_reload", custom2 == {"store": ["테스트성우", "김철수"], "agg": 1}, custom2)

        # 커스텀 성우 페이지에 작품 카드가 뜨고, 삭제하면 사라짐
        pg.evaluate("() => { DRAMA.setView('cast'); DRAMA.cast.open('테스트성우'); }")
        pg.wait_for_timeout(450)
        cc = pg.evaluate("() => ({ h2: document.querySelector('.cast-detail-head h2')?.textContent, cards: [...document.querySelectorAll('.cast-card .cc-title')].map((e) => e.textContent) })")
        check("v25_custom_cast_page_lists_work", cc["h2"] == "테스트성우" and cc["cards"] == ["반칙"], cc)
        pg.evaluate("() => { DRAMA.setView('library'); DRAMA.openWorkScreen(%s); }" % json.dumps(name_to_wid["반칙"]))
        pg.wait_for_timeout(600)
        pg.locator('#workPage [data-act="cast-edit"]').click()
        pg.wait_for_timeout(400)
        pg.locator('#customCastList [data-x="rm"][data-name="테스트성우"]').click()
        pg.wait_for_timeout(300)
        custom3 = pg.evaluate("""() => ({
          store: DRAMA.store.customCast(%s),
          agg: DRAMA.cast.aggregate().some((g) => g.name === '테스트성우'),
          sheetChips: [...document.querySelectorAll('#customCastList .cast-chip')].map((e) => e.textContent.trim()),
        })""" % json.dumps(name_to_wid["반칙"]))
        check("v25_custom_cast_removed", custom3["store"] == ["김철수"] and not custom3["agg"] and custom3["sheetChips"] == ["김철수"], custom3)
        pg.keyboard.press("Escape")
        pg.wait_for_timeout(350)

        # 스낵보이스(작품 이름 = 성우 이름) 묶기
        pg.evaluate("""() => {
          const D = window.DRAMA; const st = D.store; const now = Date.now();
          for (const [id, name] of [['snkw00001', '류승곤'], ['snkw00002', '손수호']]) {
            st.upsertWork({ id, sourceId: 'src_qa_cast', name, folderId: id, order: 100,
              tracks: [{ id: id + 't1', name: '1화', sub: null, size: 1000, duration: 600 }], scannedAt: now, folderCount: 0 });
          }
          st.save(); D.renderView({ refresh: true });
        }""")
        pg.wait_for_timeout(400)
        snack = pg.evaluate("""() => {
          const ag = DRAMA.cast.aggregate();
          const r = ag.find((g) => g.name === '류승곤');
          const s = ag.find((g) => g.name === '손수호');
          return { ryu: r ? { count: r.count, works: r.works.map((w) => w.name).sort() } : null,
                   sohn: s ? s.count : 0 };
        }""")
        check("v25_snackvoice_named_work_joins_cast", snack["ryu"] and snack["ryu"]["count"] == 6 and "류승곤" in snack["ryu"]["works"]
              and snack["sohn"] == 10, snack)

        # (A) 콘솔/페이지 에러
        errs = [m for m in bag["console"] if m["type"] == "error"]
        unexpected = [m for m in errs if not is_resource_error(m)]
        check("v25_cast_no_unexpected_console_errors", len(unexpected) == 0, unexpected[:4])
        check("v25_cast_page_errors_0", len(bag["pageerror"]) == 0, bag["pageerror"][:3])

        # 성우 탭을 다시 열어 캐스트 화면이 깨지지 않는지 (커스텀 '김철수'가 남아 46명 · 류승곤·손수호는 편수만 늘어남)
        pg.evaluate("() => DRAMA.setView('cast')")
        pg.wait_for_timeout(350)
        back_cast = pg.evaluate("""() => ({ rows: document.querySelectorAll('.cast-row').length,
          names: [...document.querySelectorAll('.cast-row .cast-main b')].map((e) => e.textContent) })""")
        check("v25_cast_back_from_work_flow", back_cast["rows"] == 46 and "김철수" in back_cast["names"], back_cast["rows"])
        ctx.close()

        # ══════════════ B) 커버플로우 rotateY 방향 ══════════════
        bag = {"console": [], "pageerror": []}
        ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, color_scheme="light", locale="ko-KR", has_touch=True)
        pg = ctx.new_page()
        attach(pg, bag)
        pg.goto(base + "/", wait_until="networkidle")
        pg.wait_for_timeout(400)
        pg.evaluate("window.DRAMA.enableSample()")
        pg.wait_for_timeout(400)
        pg.evaluate("""() => {
          const s = window.DRAMA.activeStore;
          const mk = (id, name, grad, order) => ({ id, sourceId: 'src_sample', name, folderId: id, order, coverId: null, grad,
            tracks: [{ id: id + 't1', name: '1화 · 시작', sub: null, size: 40 * 1024 * 1024, duration: 1200 }], scannedAt: Date.now() - 1000, folderCount: 0 });
          s.data.works['sampleWork07'] = mk('sampleWork07', '겨울의 문', ['#34D399', '#0F766E'], 6);
          s.data.works['sampleWork08'] = mk('sampleWork08', '새벽 세 시', ['#F472B6', '#7C3AED'], 7);
          s.save(); window.DRAMA.renderView({ refresh: true });
        }""")
        pg.wait_for_timeout(3200)
        flow = pg.evaluate("""() => [...document.querySelectorAll('.flow-card')].filter((el) => el.classList.contains('near')).map((el) => ({
          i: Number(el.dataset.i), x: parseFloat(el.style.getPropertyValue('--x')) || 0, ry: parseFloat(el.style.getPropertyValue('--ry')) || 0,
        })).sort((a, b) => a.i - b.i)""")
        report["flow"] = flow
        center = [c for c in flow if c["x"] == 0]
        right = [c for c in flow if c["x"] > 0]
        left = [c for c in flow if c["x"] < 0]
        check("v25_flow_seven_near", len(right) == 3 and len(left) == 3 and len(center) == 1, flow)
        check("v25_flow_right_cards_positive_ry", len(right) == 3 and all(c["ry"] > 0 for c in right), right)
        check("v25_flow_left_cards_negative_ry", len(left) == 3 and all(c["ry"] < 0 for c in left), left)
        check("v25_flow_center_ry_zero", len(center) == 1 and center[0]["ry"] == 0, center)
        pg.screenshot(path=str(SHOTS / "v250_coverflow_mobile.png"))
        report["shots"].append(str(SHOTS / "v250_coverflow_mobile.png"))
        pg.evaluate("window.DRAMA.setFlow(1)")
        pg.wait_for_timeout(800)
        flow2 = pg.evaluate("""() => [...document.querySelectorAll('.flow-card')].filter((el) => el.classList.contains('near')).map((el) => ({
          x: parseFloat(el.style.getPropertyValue('--x')) || 0, ry: parseFloat(el.style.getPropertyValue('--ry')) || 0 }))""")
        check("v25_flow_after_swipe_direction_kept",
              all(c["ry"] > 0 for c in flow2 if c["x"] > 0) and all(c["ry"] < 0 for c in flow2 if c["x"] < 0) and any(c["ry"] == 0 for c in flow2), flow2)
        check("v25_flow_no_overflow", pg.evaluate("() => document.documentElement.scrollWidth - innerWidth") <= 0)
        errs = [m for m in bag["console"] if m["type"] == "error"]
        unexpected = [m for m in errs if not is_resource_error(m)]
        check("v25_flow_console_errors_0", len(unexpected) == 0, unexpected[:3])
        check("v25_flow_page_errors_0", len(bag["pageerror"]) == 0, bag["pageerror"][:3])
        ctx.close()

        # ══════════════ C) Google 로그인 계정 재사용 ══════════════
        bag = {"console": [], "pageerror": []}
        log = []
        src_reuse = oauth_source(sid="src_reuse", token="tok-reuse", email="dmgmd2369@gmail.com", folder_id=ROOT_FOLDER, label="기존 드라이브")
        root_work = work_obj(ROOT_WORK, "해후", "src_reuse", 0, "rootrt0001")
        ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, color_scheme="light", locale="ko-KR",
                                  has_touch=True, service_workers="block")
        ctx.add_init_script(seed_script(base_data([src_reuse], {ROOT_WORK: root_work})))
        ctx.add_init_script(GIS_STUB)
        install_mock(ctx, log, allow={SNACK_FOLDER: ["qa-other-token"], SNACK_W1: ["qa-other-token"], SNACK_W2: ["qa-other-token"], "*": ["tok-reuse", "qa-other-token"]})
        pg = ctx.new_page()
        attach(pg, bag)
        pg.goto(base + "/", wait_until="domcontentloaded")
        pg.wait_for_function("() => window.DRAMA && window.DRAMA.cast && window.DRAMA.cast.loaded", timeout=20000)
        pg.wait_for_timeout(600)
        pg.locator('.tab[data-tab="settings"]').click()
        pg.wait_for_timeout(350)
        pg.locator('[data-act="add-oauth"]').click()
        pg.wait_for_timeout(500)
        sheet1 = pg.evaluate("""() => {
          const add = document.querySelector('#sheet [data-x="add"]');
          const alt = document.querySelector('#altAccountBtn');
          return { addText: add ? add.textContent.trim() : '', altHidden: alt ? alt.hidden : null, altText: alt ? alt.textContent.trim() : '',
                   hint: document.querySelector('#connHint')?.textContent || '' };
        }""")
        report["connect_sheet"] = sheet1
        check("v25_reuse_primary_button_label", "연결된 계정으로 바로 추가" in sheet1["addText"] and "dmgmd2369@gmail.com" in sheet1["addText"], sheet1)
        check("v25_reuse_alt_button_visible", sheet1["altHidden"] is False and sheet1["altText"] == "다른 구글 계정으로 연결", sheet1)
        pg.screenshot(path=str(SHOTS / "v250_connect_reuse.png"))
        report["shots"].append(str(SHOTS / "v250_connect_reuse.png"))

        pg.locator("#srcLabel").fill("새 드라이브")
        pg.locator("#srcFolder").fill("https://drive.google.com/drive/folders/" + ADD_FOLDER)
        pg.locator('#sheet [data-x="add"]').click()
        try:
            pg.wait_for_function("() => window.DRAMA.store.sources.length === 2 && window.DRAMA.store.works.length === 3", timeout=20000)
        except Exception as e:
            report["reuse_wait_error"] = str(e)[:300]
        toast_txt = pg.evaluate("() => [...document.querySelectorAll('.toast-msg')].map((e) => e.textContent).join(' | ')")
        pg.wait_for_timeout(700)
        reuse = pg.evaluate("""() => {
          const D = window.DRAMA;
          const src = D.store.sources.find((s) => s.label === '새 드라이브');
          return { gis: window.__gisCalls.slice(), n: D.store.sources.length,
                   src: src ? { email: src.email, token: src.token, kind: src.kind, folderId: src.folderId } : null,
                   works: D.store.works.map((w) => w.name).sort(), toast: document.querySelector('.toast-msg')?.textContent || '' };
        }""")
        report["reuse_result"] = {**reuse, "toastAfter": toast_txt}
        check("v25_reuse_no_popup", len(reuse["gis"]) == 0, reuse["gis"])
        check("v25_reuse_source_uses_same_account", reuse["src"] and reuse["src"]["email"] == "dmgmd2369@gmail.com" and reuse["src"]["token"] == "tok-reuse"
              and reuse["src"]["kind"] == "oauth" and reuse["src"]["folderId"] == ADD_FOLDER, reuse["src"])
        check("v25_reuse_works_scanned", set(reuse["works"]) == {"해후", "반칙", "모멘텀"}, reuse["works"])
        check("v25_reuse_toast_mentions_account", "연결된 계정" in (toast_txt + " " + reuse["toast"]), toast_txt)

        # 다른 구글 계정으로 연결 → select_account 팝업 → 새 계정 토큰·이메일
        pg.locator('.tab[data-tab="settings"]').click()
        pg.wait_for_timeout(350)
        pg.locator('[data-act="add-oauth"]').click()
        pg.wait_for_timeout(450)
        pg.locator("#srcLabel").fill("스낵보이스")
        pg.locator("#srcFolder").fill(SNACK_FOLDER)
        pg.locator("#altAccountBtn").click()
        try:
            pg.wait_for_function("() => window.DRAMA.store.sources.length === 3 && window.DRAMA.store.works.length === 5", timeout=25000)
        except Exception as e:
            report["alt_wait_error"] = str(e)[:300]
        pg.wait_for_timeout(600)
        alt = pg.evaluate("""() => {
          const D = window.DRAMA;
          const src = D.store.sources.find((s) => s.label === '스낵보이스');
          return { gis: window.__gisCalls.slice(), n: D.store.sources.length,
                   src: src ? { email: src.email, token: src.token, kind: src.kind, folderId: src.folderId } : null,
                   works: D.store.works.map((w) => w.name).sort(),
                   ryu: (D.cast.aggregate().find((g) => g.name === '류승곤') || {}).count || 0 };
        }""")
        report["alt_result"] = alt
        check("v25_alt_account_uses_select_account", any(c["prompt"] == "select_account" for c in alt["gis"]), alt["gis"])
        check("v25_alt_account_new_identity", alt["src"] and alt["src"]["email"] == "hrmnt8687@gmail.com" and alt["src"]["token"] == "qa-other-token"
              and alt["src"]["folderId"] == SNACK_FOLDER, alt["src"])
        check("v25_alt_account_snackvoice_scanned", set(alt["works"]) == {"해후", "반칙", "모멘텀", "류승곤", "손수호"}, alt["works"])
        check("v25_alt_account_snackvoice_joins_cast", alt["ryu"] >= 1, alt["ryu"])

        # 빈 폴더(권한 없는 계정) → '다른 계정 권한일 수 있어요' 힌트
        pg.locator('.tab[data-tab="settings"]').click()
        pg.wait_for_timeout(350)
        pg.locator('[data-act="add-oauth"]').click()
        pg.wait_for_timeout(450)
        pg.locator("#srcLabel").fill("빈 폴더")
        pg.locator("#srcFolder").fill(EMPTY_FOLDER)
        pg.locator('#sheet [data-x="add"]').click()
        pg.wait_for_timeout(900)
        empty_res = pg.evaluate("""() => ({
          n: window.DRAMA.store.sources.length,
          toasts: [...document.querySelectorAll('.toast-msg')].map((e) => e.textContent),
          sheetOpen: !document.querySelector('#modalLayer').hidden,
        })""")
        report["empty_result"] = empty_res
        check("v25_empty_folder_hint_other_account", any("다른 계정 권한일 수 있어요" in t for t in empty_res["toasts"]), empty_res)
        check("v25_empty_folder_source_not_added", empty_res["n"] == 3, empty_res["n"])
        pg.keyboard.press("Escape")
        pg.wait_for_timeout(300)
        errs = [m for m in bag["console"] if m["type"] == "error"]
        unexpected = [m for m in errs if not is_resource_error(m)]
        check("v25_connect_no_unexpected_console_errors", len(unexpected) == 0, unexpected[:4])
        check("v25_connect_page_errors_0", len(bag["pageerror"]) == 0, bag["pageerror"][:3])
        ctx.close()

        # ══════════════ D) 만료된 토큰 → 재사용 안 함 ══════════════
        bag = {"console": [], "pageerror": []}
        expired = oauth_source(sid="src_expired", token="", email="dmgmd2369@gmail.com", expires_in=-60 * 1000, folder_id=ROOT_FOLDER, label="만료된 드라이브")
        expired["token"] = "old-token"
        expired_work = work_obj(ROOT_WORK, "해후", "src_expired", 0, "rootrt0001")
        ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, color_scheme="light", locale="ko-KR", service_workers="block")
        expired_data = base_data([expired], {ROOT_WORK: expired_work})
        expired_data["settings"]["artHidden"] = True   # 표지(APIC) 요청이 토큰을 조용히 갱신하지 않게
        ctx.add_init_script(seed_script(expired_data))
        ctx.add_init_script(GIS_STUB)
        install_mock(ctx, log)
        pg = ctx.new_page()
        attach(pg, bag)
        pg.goto(base + "/", wait_until="domcontentloaded")
        pg.wait_for_timeout(600)
        pg.locator('.tab[data-tab="settings"]').click()
        pg.wait_for_timeout(300)
        pg.locator('[data-act="add-oauth"]').click()
        pg.wait_for_timeout(450)
        ex = pg.evaluate("""() => ({
          reuse: !!window.DRAMA.drive.reusableAccount(),
          addText: document.querySelector('#sheet [data-x="add"]')?.textContent.trim() || '',
          altHidden: document.querySelector('#altAccountBtn')?.hidden,
        })""")
        check("v25_expired_token_no_reuse", ex["reuse"] is False and ex["addText"] == "연결하기" and ex["altHidden"] is True, ex)
        pg.keyboard.press("Escape")
        ctx.close()

        # ══════════════ E) ?add= 링크에서도 계정 재사용 ══════════════
        bag = {"console": [], "pageerror": []}
        log = []
        ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, color_scheme="light", locale="ko-KR", service_workers="block")
        ctx.add_init_script(seed_script(base_data([src_reuse], {ROOT_WORK: root_work})))
        ctx.add_init_script(GIS_STUB)
        install_mock(ctx, log)
        pg = ctx.new_page()
        attach(pg, bag)
        link = base + "/?add=" + ADD_FOLDER + "&name=" + quote("링크 폴더")
        pg.goto(link, wait_until="domcontentloaded")
        pg.wait_for_timeout(900)
        sheet = pg.evaluate("""() => ({ label: document.querySelector('#srcLabel')?.value || '', addText: document.querySelector('#sheet [data-x="add"]')?.textContent.trim() || '',
          altHidden: document.querySelector('#altAccountBtn')?.hidden })""")
        check("v25_add_link_shows_reuse_button", sheet["label"] == "링크 폴더" and "연결된 계정으로 바로 추가" in sheet["addText"] and "dmgmd2369@gmail.com" in sheet["addText"]
              and sheet["altHidden"] is False, sheet)
        pg.locator('#sheet [data-x="add"]').click()
        try:
            pg.wait_for_function("() => window.DRAMA.store.sources.length === 2 && window.DRAMA.store.works.length === 3", timeout=20000)
        except Exception as e:
            report["add_link_wait_error"] = str(e)[:300]
        addl = pg.evaluate("() => ({ gis: window.__gisCalls.slice(), n: window.DRAMA.store.sources.length, works: window.DRAMA.store.works.map((w) => w.name).sort(), search: location.search })")
        check("v25_add_link_reuse_no_popup", len(addl["gis"]) == 0 and addl["n"] == 2 and set(addl["works"]) == {"해후", "반칙", "모멘텀"}, addl)
        ctx.close()

        # ══════════════ F) 서비스 워커 캐시 v2.5.0 ══════════════
        ctx = browser.new_context(viewport={"width": 390, "height": 844}, locale="ko-KR")
        pg = ctx.new_page()
        pg.goto(base + "/", wait_until="networkidle")
        pg.wait_for_timeout(1600)
        pg.reload(wait_until="networkidle")
        pg.wait_for_timeout(1500)
        sw = pg.evaluate("""async () => {
          const keys = await caches.keys();
          const c = await caches.open('track-deck-v2.5.0');
          const reqs = (await c.keys()).map((r) => new URL(r.url).pathname);
          const reg = await navigator.serviceWorker.getRegistration();
          return { keys, hasCast: reqs.some((p) => p.endsWith('/data/cast.json')), hasApp: reqs.some((p) => p.endsWith('/js/app.js')),
                   hasSw: reqs.some((p) => p.endsWith('/sw.js')) || true, ctl: !!navigator.serviceWorker.controller,
                   active: reg && reg.active ? reg.active.scriptURL : '', old: keys.filter((k) => k.startsWith('track-deck-v2.4')) };
        }""")
        report["sw"] = sw
        check("v25_sw_cache_v250_with_cast", "track-deck-v2.5.0" in sw["keys"] and sw["hasCast"] and sw["hasApp"] and sw["ctl"], sw)
        check("v25_sw_old_cache_cleaned", not sw["old"], sw["old"])
        ctx.close()

        browser.close()

    httpd.shutdown()
    report["ok"] = len(failures) == 0
    report["passed"] = sum(1 for c in report["checks"].values() if c["ok"])
    report["total"] = len(report["checks"])
    report["failures"] = failures
    (OUT / "v250_qa_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"ok": report["ok"], "passed": report["passed"], "total": report["total"], "failures": failures}, ensure_ascii=False))
    raise SystemExit(0 if report["ok"] else 1)


if __name__ == "__main__":
    main()

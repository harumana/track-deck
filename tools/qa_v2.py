#!/usr/bin/env python3
"""TRACK DECK v2.4 QA — Playwright로 모바일(390×844, 라이트/다크)·데스크톱(1440×900)을 검증한다.

  python3 tools/qa_v2.py                # 기본: ../../downloads/track_deck_v2 에 캡처 저장
  DRAMA_QA_OUT=/path python3 tools/qa_v2.py

검사 항목
  - 콘솔/페이지 에러 0, 가로 오버플로 0
  - 커버플로우: 양옆 표지가 바깥으로 부채처럼 펼쳐지는 정방향(왼쪽 rotateY −, 오른쪽 rotateY +),
    중앙 표지 4모서리가 뷰포트 안(클리핑 없음), 중앙이 가장 앞
  - 샘플 작품 6개 · 북마크 5개 주입 상태
  - 보안: 백업 JSON에 apiKey·token·expiresAt 제외, 스키마 검증·__proto__ 오염 차단,
    safeUrl()/safeImgUrl() 차단 목록
  - 컬러 이모지 0 (모든 아이콘 단색 선 SVG), 하단 탭 4개
  - 인터랙션: cmdk 검색, A-B 반복, 구간 저장 원탭, 시트 드래그, 테마 전환, 커버플로우 스와이프

환경: 이 저장소의 상위가 작업 공간(`downloads/track_deck_v2`)이고,
Playwright 크로미움은 LD_LIBRARY_PATH(AQA_CHROMELIBS)를 따로 요구할 수 있다.
"""
import json
import os
import pathlib
import re
import socket
import sys
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = pathlib.Path(os.environ.get("DRAMA_QA_OUT", str(ROOT.parent.parent / "downloads" / "track_deck_v2")))
CHROMELIBS = os.environ.get("DRAMA_QA_CHROMELIBS", "/workspace/.local/chromelibs/usr/lib/x86_64-linux-gnu")
if pathlib.Path(CHROMELIBS).is_dir():
    os.environ["LD_LIBRARY_PATH"] = CHROMELIBS + ":" + os.environ.get("LD_LIBRARY_PATH", "")

os.environ.setdefault("PLAYWRIGHT_BROWSERS_PATH", os.path.expanduser("~/.cache/ms-playwright"))
if not pathlib.Path(os.environ["PLAYWRIGHT_BROWSERS_PATH"]).is_dir() and pathlib.Path("/workspace/.cache/ms-playwright").is_dir():
    os.environ["PLAYWRIGHT_BROWSERS_PATH"] = "/workspace/.cache/ms-playwright"

from playwright.sync_api import sync_playwright  # noqa: E402


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args, **kwargs):  # 조용히
        pass


def serve(directory):
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()
    handler = partial(QuietHandler, directory=str(directory))
    httpd = ThreadingHTTPServer(("127.0.0.1", port), handler)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd, f"http://127.0.0.1:{port}"


SEC_JS = r"""
async () => {
  const { Store } = await import('/js/store.js');
  const U = await import('/js/ui.js');
  const out = { pass: {}, details: {} };

  // 1) 백업 내보내기에서 비밀값 제외
  const key = 'qa_sec_' + Date.now();
  const s = new Store(key);
  s.reset();
  s.addSource({ kind: 'public', label: '공개', folderId: '1AbCdEfGhIjKlMnOpQrStUvWxYz', apiKey: 'AIzaSECRETKEY' });
  s.addSource({ kind: 'oauth', label: '계정', folderId: '1ZzYyXxWwVvUuTtSsRrQqPpOoNn', token: 'ya29.SECRETTOKEN', expiresAt: 9999999999999, email: 'x@y.z' });
  s.upsertWork({ id: '1WorkFolderId000000000000000', sourceId: s.sources[0].id, name: '유실', tracks: [{ id: '1TrackFile000000000000000', name: '1화', sub: null, size: 100, duration: 600 }] });
  s.setPosition('1TrackFile000000000000000', 42, 600);
  s.addSegment({ workId: '1WorkFolderId000000000000000', trackId: '1TrackFile000000000000000', a: 10, b: 20, memo: '명장면', quote: '대사 인용' });
  s.bumpRecent('1WorkFolderId000000000000000', '1TrackFile000000000000000');
  const dumpObj = s.exportObject();
  const dump = JSON.stringify(dumpObj);
  out.pass.exportExcludesSecrets = !dump.includes('AIzaSECRETKEY') && !dump.includes('ya29.SECRETTOKEN') && !dump.includes('"apiKey"') && !dump.includes('"token"') && !dump.includes('"expiresAt"');
  out.details.exportKeys = Object.keys(dumpObj.sources[0]);

  // 2) 정상 백업 왕복 — quote·isPrivate까지 보존, 토큰은 비움
  const s2 = new Store(key + '_b');
  const summary = s2.importObject(JSON.parse(dump), { merge: false });
  const seg = s2.segments()[0];
  out.pass.roundtrip = summary.sources === 2 && summary.works === 1 && summary.segments === 1
    && s2.sources[0].token === '' && s2.sources[0].apiKey === ''
    && s2.position('1TrackFile000000000000000').t === 42
    && seg.memo === '명장면' && seg.quote === '대사 인용' && seg.isPrivate === true;
  out.details.roundtrip = summary;

  // 3) 스키마 검증 — 형식이 틀린 백업은 거부
  let badThrow = 0;
  const bads = [
    { app: 'OTHER APP', settings: {}, sources: [] },
    { app: 'DRAMA BOX', settings: [], works: {} },
    { app: 'DRAMA BOX', settings: {}, sources: 'nope' },
    { app: 'DRAMA BOX', settings: {}, works: [], segments: [] },
  ];
  for (const b of bads) { try { s2.importObject(b); } catch (e) { badThrow += 1; } }
  out.pass.schemaRejectsInvalid = badThrow === bads.length;
  out.details.schemaRejected = badThrow;

  // 4) __proto__ 오염 차단 (가져오기 + 읽기)
  const evil = JSON.parse('{"app":"DRAMA BOX","settings":{},"sources":[],"positions":{"__proto__":{"polluted":"yes"}},"recent":[],"segments":[],"works":{"__proto__":{"id":"1BadBadBadBadBadBadBad","name":"evil"},"1GoodWorkId00000000000000":{"__proto__":{"x":1},"id":"1GoodWorkId00000000000000","name":"ok","tracks":[]}}}');
  s2.importObject(evil, { merge: false });
  const polluted = ({}).polluted !== undefined || Object.prototype.polluted !== undefined;
  localStorage.setItem(key + '_proto', '{"__proto__":{"readPolluted":true}}');
  const s3 = new Store(key + '_proto');
  const readPolluted = ({}).readPolluted !== undefined || Object.prototype.readPolluted !== undefined || s3.data.readPolluted !== undefined;
  out.pass.protoPollutionBlocked = !polluted && !readPolluted && Object.keys(s2.data.works).length === 1;
  out.details.worksAfterEvil = Object.keys(s2.data.works);

  // 5) safeUrl / safeImgUrl
  const bad = ['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'vbscript:msgbox(1)', 'java\tscript:alert(1)', 'java\\script:alert(1)', '  ', 'file:///etc/passwd'];
  const badOk = bad.every((u) => U.safeUrl(u) === '');
  const goodOk = U.safeUrl('https://www.googleapis.com/drive/v3/files/x') === 'https://www.googleapis.com/drive/v3/files/x'
    && U.safeUrl('/_drive/src/file') === '/_drive/src/file'
    && U.safeUrl('//evil.example/x') === 'https://evil.example/x';
  const imgOk = U.safeImgUrl('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==') !== ''
    && U.safeImgUrl('data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+') === ''
    && U.safeImgUrl('data:text/html;base64,PHNjcmlwdD4=') === ''
    && U.safeImgUrl('javascript:alert(1)') === ''
    && U.safeImgUrl('https://www.googleapis.com/x') === 'https://www.googleapis.com/x';
  out.pass.safeUrl = badOk && goodOk;
  out.pass.safeImgUrl = imgOk;

  // 테스트 키 정리
  [key, key + '_b', key + '_proto'].forEach((k) => localStorage.removeItem(k));
  return out;
}
"""


def attach(pg, bag):
    pg.on("console", lambda m: bag["console"].append({"type": m.type, "text": m.text}) if m.type == "error" else None)
    pg.on("pageerror", lambda e: bag["pageerror"].append(str(e)))


GEOM_JS = r"""
() => {
  const vw = window.innerWidth, vh = window.innerHeight;
  const overflow = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - vw;
  const stage = document.querySelector('#flowStage');
  const cards = [...document.querySelectorAll('.flow-card')];
  const center = document.querySelector('.flow-card.on');
  const sides = cards.filter((c) => c.classList.contains('side')).map((c) => ({
    i: Number(c.dataset.i),
    x: parseFloat(c.style.getPropertyValue('--x')),
    z: parseFloat(c.style.getPropertyValue('--z')),
    ry: parseFloat(c.style.getPropertyValue('--ry')),
    scale: parseFloat(c.style.getPropertyValue('--s')),
    zIndex: Number(c.style.zIndex),
    visible: getComputedStyle(c).opacity !== '0',
  }));
  const r = center.getBoundingClientRect();
  const cr = document.querySelector('.flow-card.on .cover').getBoundingClientRect();
  const emoji = (document.body.innerText.match(/\p{Extended_Pictographic}/gu) || []);
  const tabs = [...document.querySelectorAll('.dock .tab')].map((t) => t.textContent.trim());
  const icons = [...document.querySelectorAll('svg.ic')].filter((s) => s.getClientRects().length > 0);
  const strokes = [...new Set(icons.map((s) => getComputedStyle(s).strokeWidth))];
  const iconStroke = icons.length ? getComputedStyle(icons[0]).strokeWidth : '';
  return {
    vw, vh, overflow,
    center: { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height, zIndex: Number(center.style.zIndex), x: parseFloat(center.style.getPropertyValue('--x')), ry: parseFloat(center.style.getPropertyValue('--ry')) },
    centerCover: { left: cr.left, right: cr.right, top: cr.top, bottom: cr.bottom },
    sides,
    centerInViewport: cr.left >= 0 && cr.top >= 0 && cr.right <= vw && cr.bottom <= vh,
    sidesFaceCenter: sides.length === 2 && sides.some((s) => s.x < 0 && s.ry < 0) && sides.some((s) => s.x > 0 && s.ry > 0),
    centerFront: sides.every((s) => Number(center.style.zIndex) > s.zIndex),
    emojiCount: emoji.length, emoji: emoji.slice(0, 5),
    tabs, iconCount: icons.length, iconStroke, strokes,
  };
}
"""


def shot(pg, name):
    path = OUT / name
    pg.screenshot(path=str(path))
    return str(path)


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

        # ───────── 1) 모바일 라이트 ─────────
        bag = {"console": [], "pageerror": []}
        ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, color_scheme="light", locale="ko-KR")
        pg = ctx.new_page()
        attach(pg, bag)
        pg.goto(base + "/", wait_until="networkidle")
        pg.wait_for_timeout(500)
        check("onboard_shown_when_empty", pg.locator(".onboard").count() == 1)
        brand = pg.evaluate("({title: document.title, brand: document.querySelector('.brand')?.textContent?.trim() || '', onboard: document.querySelector('.onboard h2')?.textContent?.trim() || '', version: window.DRAMA.version})")
        check("brand_track_deck", brand["title"] == "TRACK DECK" and brand["brand"] == "TRACK DECK" and "TRACK DECK" in brand["onboard"], brand)
        check("app_version_2_5_0", brand["version"] == "2.5.0", brand["version"])
        report["shots"].append(shot(pg, "_debug_onboard.png"))
        # 온보딩: '01. 드씨 연결' → 연결 시트에 이름이 미리 채워진다 · 닫기
        pg.locator('[data-act="connect-jjoo"]').click()
        pg.wait_for_timeout(450)
        sheet = pg.evaluate("({title: document.querySelector('#sheet h2')?.textContent, label: document.querySelector('#srcLabel')?.value, folderPlaceholder: document.querySelector('#srcFolder')?.placeholder})")
        check("onboard_connect_jjoo_sheet_prefilled", sheet["title"] == "드라이브 연결" and sheet["label"] == "01. 드씨", sheet)
        pg.keyboard.press("Escape")
        pg.wait_for_timeout(350)
        # 온보딩: '샘플로 체험하기' 버튼 클릭
        pg.locator('[data-act="sample-on"]').click()
        pg.wait_for_timeout(3200)  # 토스트가 사라진 뒤
        w = pg.evaluate("({works: DRAMA.activeStore.works.length, segs: DRAMA.activeStore.segments().length, cards: document.querySelectorAll('.flow-card').length})")
        check("sample_6works_5bookmarks", w["works"] == 6 and w["segs"] == 5 and w["cards"] == 6, w)
        g = pg.evaluate(GEOM_JS)
        report["geometry"] = g
        check("mobile_light_no_h_overflow", g["overflow"] <= 0, g["overflow"])
        check("coverflow_center_in_viewport", g["centerInViewport"], g["centerCover"])
        check("coverflow_sides_face_center", g["sidesFaceCenter"], g["sides"])
        check("coverflow_center_in_front", g["centerFront"], g["center"])
        check("no_color_emoji", g["emojiCount"] == 0, g["emoji"])
        check("tabs_5", g["tabs"] == ["보관함", "성우", "북마크", "재생목록", "설정"], g["tabs"])
        check("icons_line_svg", g["iconCount"] > 10 and all(1.4 <= float(w.replace("px", "")) <= 2.2 for w in g["strokes"]), g["strokes"])
        report["shots"].append(shot(pg, "01_mobile_light_home.png"))

        # 커버플로우: 옆 카드의 보이는 바깥쪽 모서리를 탭 → 가운데로
        side_box = pg.evaluate("""() => {
          const c = [...document.querySelectorAll('.flow-card.side')].find((el) => parseFloat(el.style.getPropertyValue('--x')) > 0)
            || document.querySelector('.flow-card.side');
          const r = c.getBoundingClientRect();
          const x = parseFloat(c.style.getPropertyValue('--x'));
          const y = r.top + r.height / 2;
          // v2.5: 옆 카드가 바깥쪽으로 기울어 가운데 카드에 가려지는 부분이 생기므로
          // 실제로 그 카드가 잡히는(elementFromPoint) 보이는 지점을 찾아 누른다
          const from = x > 0 ? r.right - 3 : r.left + 3;
          const to = x > 0 ? r.left : r.right;
          const step = x > 0 ? -3 : 3;
          for (let px = from; (x > 0 ? px > to : px < to); px += step) {
            const hit = document.elementFromPoint(px, y);
            if (hit && hit.closest && hit.closest('.flow-card') === c) return { x: px, y };
          }
          return { x: x > 0 ? r.right - 26 : r.left + 26, y };
        }""")
        pg.mouse.click(side_box["x"], side_box["y"])
        pg.wait_for_timeout(700)
        idx_after_click = pg.evaluate("DRAMA.flowIndex")
        check("coverflow_side_click_rotates", idx_after_click == 1, idx_after_click)
        pg.evaluate("DRAMA.setFlow(0)")
        pg.wait_for_timeout(500)
        box = pg.locator("#flowStage").bounding_box()
        drag_y = box["y"] + 6   # 표지 위쪽 빈 여백 — 카드가 아닌 스테이지에서 시작
        pg.mouse.move(box["x"] + 140, drag_y)
        pg.mouse.down()
        pg.mouse.move(box["x"] + 36, drag_y, steps=6)
        pg.mouse.up()
        pg.wait_for_timeout(500)
        idx_after_swipe = pg.evaluate("DRAMA.flowIndex")
        check("coverflow_drag_swipe", idx_after_swipe == 1, idx_after_swipe)
        pg.evaluate("DRAMA.setFlow(0)")
        pg.wait_for_timeout(600)

        # 표지벽 전환
        pg.locator('[data-act="viewmode"][data-mode="grid"]').click()
        pg.wait_for_timeout(400)
        wall = pg.evaluate("({tiles: document.querySelectorAll('.wall .tile').length, overflow: document.documentElement.scrollWidth - innerWidth})")
        check("grid_wall_toggle", wall["tiles"] == 6 and wall["overflow"] <= 0, wall)
        pg.wait_for_timeout(350)
        report["shots"].append(shot(pg, "_debug_grid.png"))
        pg.locator('[data-act="viewmode"][data-mode="flow"]').click()
        pg.wait_for_timeout(600)

        # cmdk 빠른 검색 (⌘K / 검색 버튼)
        pg.keyboard.press("Control+k")
        pg.wait_for_timeout(350)
        check("cmdk_opens", pg.locator("#cmdk.open").count() == 1)
        pg.locator("#cmdInput").fill("유실")
        pg.wait_for_timeout(350)
        cmd = pg.evaluate("({groups: [...document.querySelectorAll('.cmd-label')].map(e=>e.textContent), items: document.querySelectorAll('.cmd-item').length, first: document.querySelector('.cmd-item b')?.textContent})")
        check("cmdk_searches_works_tracks_memos", "작품" in cmd["groups"] and "트랙" in cmd["groups"] and cmd["items"] >= 2, cmd)
        pg.locator("#cmdInput").fill("겨울")
        pg.wait_for_timeout(300)
        cmd2 = pg.evaluate("({groups: [...document.querySelectorAll('.cmd-label')].map(e=>e.textContent), items: document.querySelectorAll('.cmd-item').length})")
        check("cmdk_searches_dialogue_memo", "대사 메모" in cmd2["groups"], cmd2)
        # Enter → 작품 상세 페이지
        pg.locator("#cmdInput").fill("해후")
        pg.wait_for_timeout(300)
        pg.keyboard.press("Enter")
        pg.wait_for_timeout(700)
        page_state = pg.evaluate("({open: document.querySelector('#workPage').classList.contains('open'), title: document.querySelector('.ws-hero h1')?.textContent, rows: document.querySelectorAll('#workPage .trow').length, overflow: document.documentElement.scrollWidth - innerWidth})")
        check("search_enter_opens_work_page", page_state["open"] and page_state["title"] == "해후" and page_state["rows"] == 4, page_state)
        report["shots"].append(shot(pg, "_debug_work_page.png"))

        # 트랙 담기(선택한 트랙만) → 재생목록 확인
        pg.locator('#workPage .trow .tadd').first.click()
        pg.wait_for_timeout(300)
        qlen = pg.evaluate("DRAMA.player.queue.length")
        check("queue_add_single_track", qlen == 1, qlen)
        pg.locator('[data-act="close-work"]').click()
        pg.wait_for_timeout(650)

        # 트랙 재생 → 플레이어 시트 + A-B 반복 + 구간 즐겨찾기
        pg.evaluate("""() => { const D = window.DRAMA; const w = D.activeStore.work('sampleWork01'); return D.playWork(w, 2); }""")
        pg.wait_for_timeout(1200)
        pg.evaluate("""() => { const D = window.DRAMA; D.player.setAB(754, 850); D.player.seek(782); }""")
        pg.wait_for_timeout(900)
        pl = pg.evaluate("""() => {
          const sheet = document.querySelector('#playerSheet');
          const segs = [...document.querySelectorAll('#segList .seg')];
          const last = segs[segs.length - 1];
          let meta = null;
          try { const md = navigator.mediaSession.metadata; meta = md ? { title: md.title, artist: md.artist, artwork: md.artwork.length } : null; } catch {}
          const pos = window.DRAMA.activeStore.position('sampleTrk0103');
          const lr = last ? last.getBoundingClientRect() : null;
          return {
            open: document.querySelector('#player').classList.contains('open'),
            loopOn: document.querySelector('#abbox').classList.contains('loop'),
            loopLabel: document.querySelector('#abLoop').textContent,
            aTime: document.querySelector('#aTime').textContent,
            bTime: document.querySelector('#bTime').textContent,
            segs: segs.length,
            segTexts: segs.map((s) => s.querySelector('.st').textContent),
            segLastBottom: lr ? lr.bottom : null,
            vh: innerHeight,
            overflow: document.documentElement.scrollWidth - innerWidth,
            playing: !document.querySelector('#audio').paused,
            eyebrow: document.querySelector('#playerEyebrow').textContent,
            meta,
            pos,
          };
        }""")
        report["player"] = pl
        check("player_opens_bottom_sheet", pl["open"])
        check("player_ab_loop_active", pl["loopOn"] and pl["loopLabel"] == "반복 중" and pl["aTime"] == "12:34" and pl["bTime"] == "14:10", pl)
        check("player_segments_list_below_visible", pl["segs"] == 2 and pl["segLastBottom"] is not None and pl["segLastBottom"] <= pl["vh"], pl)
        check("player_no_h_overflow", pl["overflow"] <= 0, pl["overflow"])
        check("media_session_metadata", bool(pl["meta"]) and pl["meta"]["title"] == "3화 · 다시, 겨울" and pl["meta"]["artist"] == "유실" and pl["meta"]["artwork"] >= 1, pl["meta"])
        check("position_autosaved", bool(pl["pos"]) and pl["pos"]["t"] > 0, pl["pos"])
        report["shots"].append(shot(pg, "03_mobile_player.png"))

        # 구간 저장 원탭
        before = pg.evaluate("DRAMA.activeStore.segments().length")
        pg.locator("#btnMark").click()
        pg.wait_for_timeout(450)
        after = pg.evaluate("DRAMA.activeStore.segments().length")
        toast_txt = pg.evaluate("document.querySelector('.toast .toast-msg')?.textContent || ''")
        check("one_tap_save_segment", after == before + 1 and "저장" in toast_txt, {"before": before, "after": after, "toast": toast_txt})
        pg.wait_for_timeout(3000)
        # 방금 저장한 빈 메모 구간은 지워 샘플 5개 상태로 되돌린다
        pg.evaluate("""() => { const D = window.DRAMA; const segs = D.activeStore.segments(); const empty = segs.find((g) => !g.memo && !g.quote); if (empty) D.activeStore.removeSegment(empty.id); D.renderView && D.renderView(); }""")

        # A-B 해제
        pg.locator("#abClear").click()
        pg.wait_for_timeout(300)
        ab_after = pg.evaluate("({loop: document.querySelector('#abbox').classList.contains('loop'), state: document.querySelector('#abState').textContent})")
        check("ab_clear_resets", (not ab_after["loop"]) and ab_after["state"] == "대기", ab_after)

        # 시트 드래그: 핸들 위로 → 확장, 아래로 → 닫기
        grip = pg.locator("#playerGrip").bounding_box()
        pg.mouse.move(grip["x"] + 30, grip["y"] + 14)
        pg.mouse.down()
        pg.mouse.move(grip["x"] + 30, grip["y"] + 14 - 90, steps=8)
        pg.mouse.up()
        pg.wait_for_timeout(700)
        full = pg.evaluate("document.querySelector('#playerSheet').classList.contains('full')")
        check("player_drag_up_expands", full)
        grip = pg.locator("#playerGrip").bounding_box()
        pg.mouse.move(grip["x"] + 30, grip["y"] + 14)
        pg.mouse.down()
        pg.mouse.move(grip["x"] + 30, grip["y"] + 14 + 120, steps=8)
        pg.mouse.up()
        pg.wait_for_timeout(500)
        still_open = pg.evaluate("document.querySelector('#player').classList.contains('open')")
        check("player_drag_down_collapses_to_peek", still_open and not pg.evaluate("document.querySelector('#playerSheet').classList.contains('full')"))
        grip = pg.locator("#playerGrip").bounding_box()
        pg.mouse.move(grip["x"] + 30, grip["y"] + 14)
        pg.mouse.down()
        pg.mouse.move(grip["x"] + 30, grip["y"] + 14 + 190, steps=8)
        pg.mouse.up()
        pg.wait_for_timeout(800)
        closed = pg.evaluate("!document.querySelector('#player').classList.contains('open')")
        check("player_drag_down_closes", closed)
        mini = pg.evaluate("({hidden: document.querySelector('#mini').hidden, track: document.querySelector('#miniTrack').textContent, overflow: document.documentElement.scrollWidth - innerWidth})")
        check("mini_player_visible_after_close", not mini["hidden"] and mini["track"].startswith("3화"), mini)
        pg.wait_for_timeout(400)
        report["shots"].append(shot(pg, "_debug_mini.png"))

        # 북마크 탭 (NIJI VOICE v214 A안)
        pg.locator('.tab[data-tab="bookmarks"]').click()
        pg.wait_for_timeout(500)
        bm = pg.evaluate("""() => {
          const card = document.querySelector('.bm-card');
          const q = card?.querySelector('.bm-quote');
          const m = card?.querySelector('.bm-memo');
          const cs = q ? getComputedStyle(q) : null;
          return {
            groups: document.querySelectorAll('.bm-group').length,
            openGroups: document.querySelectorAll('.bm-group.open').length,
            cards: document.querySelectorAll('.bm-card').length,
            quoteBorder: cs ? cs.borderLeftWidth : '',
            memoWeight: m ? getComputedStyle(m).fontWeight : '',
            privateBadge: document.querySelector('.bm-private')?.textContent.trim(),
            timePill: card?.querySelector('.bm-time')?.textContent,
            overflow: document.documentElement.scrollWidth - innerWidth,
          };
        }""")
        report["bookmarks"] = bm
        check("bookmarks_v214_layout", bm["groups"] == 3 and bm["cards"] == 5 and float(bm["quoteBorder"].replace("px", "")) >= 2 and int(bm["memoWeight"]) >= 700 and bm["privateBadge"] == "나만 보기" and bm["timePill"] == "12:34 ~ 14:10", bm)
        check("bookmarks_no_h_overflow", bm["overflow"] <= 0, bm["overflow"])
        report["shots"].append(shot(pg, "04_mobile_bookmarks.png"))
        # 접기/펼치기
        pg.locator('.bm-head').first.click()
        pg.wait_for_timeout(250)
        collapsed = pg.evaluate("document.querySelectorAll('.bm-group.open').length")
        check("bookmark_group_collapse", collapsed == bm["groups"] - 1, collapsed)
        pg.locator('.bm-head').first.click()

        # 재생목록 탭
        pg.locator('.tab[data-tab="queue"]').click()
        pg.wait_for_timeout(400)
        qv = pg.evaluate("({rows: document.querySelectorAll('#view-queue .q-row').length, now: !!document.querySelector('.now-card'), overflow: document.documentElement.scrollWidth - innerWidth})")
        check("queue_view", qv["now"] and qv["rows"] >= 4 and qv["overflow"] <= 0, qv)
        report["shots"].append(shot(pg, "_debug_queue.png"))

        # 설정 탭 + 테마 전환
        pg.locator('.tab[data-tab="settings"]').click()
        pg.wait_for_timeout(500)
        sv = pg.evaluate("({groups: document.querySelectorAll('.set-group').length, overflow: document.documentElement.scrollWidth - innerWidth})")
        check("settings_view", sv["groups"] >= 6 and sv["overflow"] <= 0, sv)
        report["shots"].append(shot(pg, "_debug_settings.png"))
        pg.locator('[data-act="theme"][data-v="dark"]').click()
        pg.wait_for_timeout(300)
        th = pg.evaluate("document.documentElement.dataset.theme")
        check("theme_manual_dark", th == "dark", th)
        pg.locator('[data-act="theme"][data-v="system"]').click()
        pg.wait_for_timeout(200)
        th2 = pg.evaluate("document.documentElement.dataset.theme")
        check("theme_back_to_system", th2 == "light", th2)

        # 백업 내보내기(실제 파일) — 비밀값이 파일에 없다
        pg.evaluate("""() => {
          const s = window.DRAMA.store;
          s.addSource({ kind: 'public', label: '키 테스트', folderId: '1QaQaQaQaQaQaQaQaQaQaQaQa', apiKey: 'AIzaQAExportSecret', email: '' });
          s.addSource({ kind: 'oauth', label: '토큰 테스트', folderId: '1QaQaQaQaQaQaQaQaQaQaQaQb', token: 'ya29.QAExportSecret', expiresAt: 9999999999999 });
          s.save();
          window.DRAMA.setView('settings');
        }""")
        pg.wait_for_timeout(500)
        with pg.expect_download() as dl_info:
            pg.locator('[data-act="export"]').click()
        dl = dl_info.value
        dl_text = pathlib.Path(dl.path()).read_text(encoding="utf-8")
        check("export_file_excludes_secrets", ("AIzaQAExportSecret" not in dl_text) and ("ya29.QAExportSecret" not in dl_text) and ('"apiKey"' not in dl_text) and ('"token"' not in dl_text) and (dl.suggested_filename.startswith("trackdeck-backup-")), dl.suggested_filename)
        pg.evaluate("() => { window.DRAMA.store.reset(); window.DRAMA.setView('library'); }")
        pg.wait_for_timeout(300)

        # 재생 자동 캐시 (IndexedDB playCache) 왕복
        cache_res = pg.evaluate("""async () => {
          const C = await import('/js/cache.js');
          await C.cacheClear();
          const mk = (n) => new Blob([new Uint8Array(n)], { type: 'audio/mpeg' });
          const ok1 = await C.cachePut('qa_trk_1', mk(2048), { trackName: 'a' });
          const ok2 = await C.cachePut('qa_trk_2', mk(4096), { trackName: 'b' });
          const ok3 = await C.cachePut('qa_trk_3', mk(1024), { trackName: 'c' });
          const hit = await C.cacheGet('qa_trk_2', { size: 4096 });
          const st = await C.cacheStats();
          const miss = await C.cacheGet('qa_trk_2', { size: 9999 });   // 크기가 다르면 버린다
          const evicted = await C.cacheEvict('');
          const st2 = await C.cacheStats();
          await C.cacheClear();
          const st3 = await C.cacheStats();
          return { ok: ok1 && ok2 && ok3, hit: !!hit && hit.blob.size === 4096, miss: miss === null, count: st.count, bytes: st.bytes, evicted, countAfter: st2.count, cleared: st3.count === 0 };
        }""")
        report["cache"] = cache_res
        check("play_cache_idb", cache_res["ok"] and cache_res["hit"] and cache_res["miss"] and cache_res["count"] == 3 and cache_res["bytes"] == 2048 + 4096 + 1024 and cache_res["evicted"] >= 1 and cache_res["countAfter"] < 3 and cache_res["cleared"], cache_res)

        # 보안 검사
        sec = pg.evaluate(SEC_JS)
        report["security"] = sec
        for k, v in sec["pass"].items():
            check("security_" + k, v, sec["details"].get(k))

        report["light_errors"] = bag
        check("mobile_light_console_errors_0", len(bag["console"]) == 0, bag["console"][:3])
        check("mobile_light_page_errors_0", len(bag["pageerror"]) == 0, bag["pageerror"][:3])
        ctx.close()

        # ───────── 2) 모바일 다크 ─────────
        bag = {"console": [], "pageerror": []}
        ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, color_scheme="dark", locale="ko-KR")
        pg = ctx.new_page()
        attach(pg, bag)
        pg.goto(base + "/", wait_until="networkidle")
        pg.wait_for_timeout(400)
        theme_auto = pg.evaluate("document.documentElement.dataset.theme")
        check("dark_auto_from_system", theme_auto == "dark", theme_auto)
        pg.evaluate("window.DRAMA.enableSample()")
        pg.wait_for_timeout(3200)
        gd = pg.evaluate(GEOM_JS)
        report["geometry_dark"] = gd
        check("mobile_dark_no_h_overflow", gd["overflow"] <= 0, gd["overflow"])
        check("dark_coverflow_center_in_viewport", gd["centerInViewport"], gd["centerCover"])
        check("dark_coverflow_sides_face_center", gd["sidesFaceCenter"], gd["sides"])
        bg = pg.evaluate("getComputedStyle(document.body).backgroundColor")
        report["dark_bg"] = bg
        report["shots"].append(shot(pg, "02_mobile_dark_home.png"))
        # 다크 모드 플레이어도 확인
        pg.evaluate("""() => { const D = window.DRAMA; return D.playWork(D.activeStore.work('sampleWork01'), 2); }""")
        pg.wait_for_timeout(1200)
        pg.evaluate("() => { window.DRAMA.player.setAB(754, 850); window.DRAMA.player.seek(782); }")
        pg.wait_for_timeout(800)
        report["shots"].append(shot(pg, "_debug_dark_player.png"))
        check("mobile_dark_console_errors_0", len(bag["console"]) == 0, bag["console"][:3])
        check("mobile_dark_page_errors_0", len(bag["pageerror"]) == 0, bag["pageerror"][:3])
        ctx.close()

        # ───────── 3) 데스크톱 1440×900 ─────────
        bag = {"console": [], "pageerror": []}
        ctx = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1, color_scheme="light", locale="ko-KR")
        pg = ctx.new_page()
        attach(pg, bag)
        pg.goto(base + "/", wait_until="networkidle")
        pg.wait_for_timeout(400)
        pg.evaluate("window.DRAMA.enableSample()")
        pg.wait_for_timeout(3200)
        gk = pg.evaluate(GEOM_JS)
        report["geometry_desktop"] = gk
        check("desktop_no_h_overflow", gk["overflow"] <= 0, gk["overflow"])
        check("desktop_coverflow_center_in_viewport", gk["centerInViewport"], gk["centerCover"])
        check("desktop_coverflow_sides_face_center", gk["sidesFaceCenter"], gk["sides"])
        app_w = pg.evaluate("document.querySelector('.app').getBoundingClientRect().width")
        check("desktop_column_centered", app_w <= 561, app_w)
        report["shots"].append(shot(pg, "_debug_desktop_light.png"))
        # 데스크톱에서 플레이어 시트 폭 확인
        pg.evaluate("""() => { const D = window.DRAMA; return D.playWork(D.activeStore.work('sampleWork01'), 2); }""")
        pg.wait_for_timeout(1100)
        sheet_w = pg.evaluate("document.querySelector('#playerSheet').getBoundingClientRect().width")
        check("desktop_player_sheet_bounded", sheet_w <= 561, sheet_w)
        report["shots"].append(shot(pg, "_debug_desktop_player.png"))
        check("desktop_console_errors_0", len(bag["console"]) == 0, bag["console"][:3])
        check("desktop_page_errors_0", len(bag["pageerror"]) == 0, bag["pageerror"][:3])
        ctx.close()

        browser.close()

    httpd.shutdown()
    report["ok"] = len(failures) == 0
    report["failures"] = failures
    (OUT / "qa_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({
        "ok": report["ok"],
        "failures": failures,
        "checks": len(report["checks"]),
        "passed": sum(1 for c in report["checks"].values() if c["ok"]),
        "shots": [s for s in report["shots"] if not pathlib.Path(s).name.startswith("_")],
    }, ensure_ascii=False, indent=2))
    if failures:
        for f in failures:
            print("FAIL:", f, json.dumps(report["checks"][f].get("detail"), ensure_ascii=False)[:400])
    sys.exit(0 if report["ok"] else 1)


if __name__ == "__main__":
    main()

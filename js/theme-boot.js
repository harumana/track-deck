/* TRACK DECK v2 — 첫 페인트 전에 테마·앨범아트 설정을 적용해 깜빡임을 막는다.
   (인라인 스크립트 대신 파일로 두어 CSP script-src 에서 'unsafe-inline' 을 쓰지 않는다)
   시스템 설정(auto)은 기기 prefers-color-scheme 을 그대로 따라간다. */
try {
  var raw = localStorage.getItem('dramabox.v1');   // 이전 이름(DRAMA BOX) 때의 키 그대로 — 기존 설정 보존
  var st = raw ? (JSON.parse(raw).settings || {}) : {};
  var th = st.theme || 'system';
  var dark = th === 'dark' || (th === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.themePref = th;
  var m = document.querySelector('meta[name="theme-color"]');
  if (m) m.setAttribute('content', dark ? '#08090d' : '#f4f5f8');
  if (st.artHidden) document.documentElement.classList.add('no-art');
} catch (e) {}

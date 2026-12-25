/**
 * TRACK DECK v2 — 재생 엔진.
 * 하나의 <audio>로 트랙 대기열, 반복, 배속, A-B 무한 반복, 수면 타이머, 위치 저장, 잠금화면 MediaSession을 맡는다.
 * 실제 URL/블롭은 주입받은 resolver가 만든다:
 *   - resolver.resolve(source, track) : 재생 캐시(IndexedDB)를 먼저 보고, 없으면 스트리밍 주소 (async)
 *   - resolver.url(source, track)     : 스트리밍 주소 (sync 폴백)
 *   - resolver.blob(source, track)    : 스트리밍이 막혔을 때 파일 전체를 내려받는 폴백
 */

const SPEEDS = [0.75, 0.8, 0.9, 1.0, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2.0];

export class Player extends EventTarget {
  constructor({ audio, resolver, onPosition, onDuration, onNotice, onRecent }) {
    super();
    this.audio = audio;
    this.resolver = resolver;
    this.onPosition = onPosition || (() => {});
    this.onDuration = onDuration || (() => {});
    this.onNotice = onNotice || (() => {});
    this.onRecent = onRecent || (() => {});

    this.queue = [];
    this.index = -1;
    this.current = null;      // { track, work, source }
    this.rate = 1;
    this.repeat = 'off';      // off | all | one
    this.ab = { a: null, b: null, active: false };
    this.sleep = { mode: null, minutes: 0, endsAt: 0 };
    this._pending = null;
    this._blobUrls = [];
    this._usingBlob = false;  // 스트리밍 실패 → blob 폴백을 이미 시도했는지
    this._srcKind = 'stream'; // stream | blob | cache
    this._loadSeq = 0;
    this._lastSave = 0;
    this._lastPosState = 0;
    this._raf = 0;
    this._timer = 0;
    this._destroyed = false;

    audio.preservesPitch = true;
    if ('webkitPreservesPitch' in audio) audio.webkitPreservesPitch = true;

    audio.addEventListener('loadedmetadata', () => this._onMeta());
    audio.addEventListener('play', () => { this._emit(); this._startLoop(); this._startTimer(); if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing'; });
    audio.addEventListener('pause', () => { this._savePosition(true); this._stopLoop(); this._emit(); if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused'; });
    audio.addEventListener('ended', () => this._onEnded());
    audio.addEventListener('error', () => this._onError());
    audio.addEventListener('timeupdate', () => this._tick());
    audio.addEventListener('ratechange', () => { this.rate = audio.playbackRate; this._emit(); });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this._savePosition(true);
    });
    window.addEventListener('pagehide', () => this._savePosition(true));

    if ('mediaSession' in navigator) this._setupMediaSession();
  }

  get playing() { return !this.audio.paused && !this.audio.ended && !!this.current; }
  get time() { return this.audio.currentTime || 0; }
  get duration() {
    const d = this.audio.duration;
    if (Number.isFinite(d) && d > 0) return d;
    return this.current?.track?.duration || 0;
  }

  _emit(extra) {
    this.dispatchEvent(new CustomEvent('state', { detail: extra || null }));
  }

  /* ---------------- queue ---------------- */
  /**
   * @param {Array} items [{ track, work, source, resumeAt }]
   * @param {number} index
   */
  loadQueue(items, index, { autoplay = true, seekTo = null } = {}) {
    this.queue = items.slice();
    this.index = Math.max(0, Math.min(index, this.queue.length - 1));
    this._loadCurrent({ autoplay, seekTo });
  }

  /** 선택한 트랙 하나만 재생 — 화면 목록 전체를 강제로 큐에 넣지 않는다 */
  loadOne(item, { autoplay = true, seekTo = null } = {}) {
    this.queue = [item];
    this.index = 0;
    this._loadCurrent({ autoplay, seekTo });
  }

  /** 재생목록 끝에 트랙을 담는다. 큐가 비어 있으면 첫 항목이 된다 */
  enqueue(item) {
    if (!item) return this.queue.length;
    const same = this.queue.findIndex((x) => x.track.id === item.track.id && x.work?.id === item.work?.id);
    if (same >= 0) return this.queue.length;
    this.queue.push(item);
    if (this.index < 0) this.index = 0;
    this._emit();
    return this.queue.length;
  }

  removeFromQueue(index) {
    if (index < 0 || index >= this.queue.length) return;
    if (index === this.index) {
      if (this.queue.length === 1) { this.stop(); return; }
      this.queue.splice(index, 1);
      this.index = Math.min(index, this.queue.length - 1);
      this._loadCurrent({ autoplay: !this.audio.paused, seekTo: null });
      return;
    }
    this.queue.splice(index, 1);
    if (index < this.index) this.index -= 1;
    this._emit();
  }

  clearQueue() {
    this.stop();
    this.queue = [];
    this.index = -1;
    this._emit();
  }

  stop() {
    try { this.audio.pause(); } catch {}
    try { this.audio.removeAttribute('src'); this.audio.load(); } catch {}
    this.current = null;
    this.ab = { a: null, b: null, active: false };
    this._pending = null;
    this._loadSeq += 1;
    this._stopLoop();
    this.dispatchEvent(new CustomEvent('time'));
    this._emit();
  }

  async _loadCurrent({ autoplay, seekTo }) {
    const item = this.queue[this.index];
    if (!item) return;
    // 트랙을 바꾸기 전에 이전 트랙의 마지막 위치를 남긴다
    if (this.current && this.current.track && this.current.track.id !== item.track.id) {
      const t = this.time;
      if (t > 0) this.onPosition(this.current.track, t, this.duration);
    }
    this.current = item;
    this.ab = { a: null, b: null, active: false };
    this._usingBlob = false;
    this._srcKind = 'stream';
    const seq = ++this._loadSeq;
    const pos = seekTo != null ? seekTo : (item.resumeAt != null ? item.resumeAt : 0);
    this._pending = { seekTo: pos, autoplay };

    this._emit();
    this.dispatchEvent(new CustomEvent('track', { detail: item }));
    this.onRecent(item);

    let src = '';
    let fromCache = false;
    if (typeof this.resolver.resolve === 'function') {
      try {
        const got = await this.resolver.resolve(item.source, item.track);
        if (seq !== this._loadSeq) {         // 그사이 다른 트랙을 골랐다
          if (got && got.url && got.revoke) { try { URL.revokeObjectURL(got.url); } catch {} }
          return;
        }
        if (got && got.url) { src = got.url; fromCache = !!got.fromCache; }
      } catch (e) {
        if (seq !== this._loadSeq) return;
      }
    }
    if (!src) {
      try { src = this.resolver.url(item.source, item.track); } catch (e) { this.onNotice(e.message || '재생 주소를 만들지 못했어요.'); }
    }
    if (!src) return;
    this._srcKind = fromCache ? 'cache' : 'stream';
    this.audio.src = src;
    this.audio.load();
    this.audio.playbackRate = this.rate;
    this._emit();

    if (pos > 0) {
      try { this.audio.currentTime = pos; } catch {}
    }
    this._lastSave = 0;
    if (autoplay) {
      const p = this.audio.play();
      if (p && p.catch) p.catch(() => { this._emit(); });
    }
  }

  _onMeta() {
    const item = this.current;
    if (!item) return;
    const d = this.audio.duration;
    if (Number.isFinite(d) && d > 0) {
      if (Math.abs((item.track.duration || 0) - d) > 0.6) {
        item.track.duration = d;
        this.onDuration(item.track, d);
      }
    }
    if (this._pending) {
      const { seekTo, autoplay } = this._pending;
      this._pending = null;
      if (seekTo > 0) {
        try { this.audio.currentTime = Math.min(seekTo, Math.max(0, (this.audio.duration || seekTo) - 0.4)); } catch {}
      }
      if (autoplay && this.audio.paused) {
        const p = this.audio.play();
        if (p && p.catch) p.catch(() => {});
      }
    }
    this._emit();
  }

  /* ---------------- transport ---------------- */
  play() {
    if (!this.current && this.queue.length) this._loadCurrent({ autoplay: true, seekTo: 0 });
    else if (this.audio.src) {
      const p = this.audio.play();
      if (p && p.catch) p.catch(() => this._emit());
    }
  }
  pause() { this.audio.pause(); }
  toggle() { if (this.playing) this.pause(); else this.play(); }

  seek(t) {
    if (!this.current) return;
    const d = this.duration;
    const target = Math.max(0, d ? Math.min(t, d) : t);
    try { this.audio.currentTime = target; } catch {}
    this._tick();
  }

  skip(sec) { this.seek(this.time + sec); }

  setRate(r) {
    const rate = Math.min(2, Math.max(0.75, Number(r) || 1));
    this.rate = Math.round(rate * 100) / 100;
    this.audio.playbackRate = this.rate;
    this._emit();
  }
  speedStep(dir = 1) {
    const i = SPEEDS.indexOf(this.rate);
    const next = SPEEDS[Math.min(SPEEDS.length - 1, Math.max(0, (i < 0 ? 3 : i) + dir))];
    this.setRate(next);
  }

  next({ manual = false } = {}) {
    if (!this.queue.length) return;
    if (!manual && this.repeat === 'one') { this.seek(0); this.play(); return; }
    if (this.index + 1 < this.queue.length) {
      this.index += 1;
      this._loadCurrent({ autoplay: true });
    } else if (this.repeat === 'all') {
      this.index = 0;
      this._loadCurrent({ autoplay: true });
    } else {
      this.pause();
      this.seek(0);
      this._emit();
    }
  }

  prev() {
    if (!this.queue.length) return;
    if (this.time > 3 || this.index <= 0) { this.seek(0); return; }
    this.index -= 1;
    this._loadCurrent({ autoplay: true });
  }

  setRepeat(mode) {
    this.repeat = ['off', 'all', 'one'].includes(mode) ? mode : 'off';
    this._emit();
  }
  cycleRepeat() {
    this.setRepeat(this.repeat === 'off' ? 'all' : this.repeat === 'all' ? 'one' : 'off');
  }

  /* ---------------- A-B ---------------- */
  setABPoint(point) {
    if (point === 'a') {
      this.ab.a = this.time;
      this.ab.active = false;
      if (this.ab.b != null && this.ab.b <= this.ab.a + 1) this.ab.b = null;
    } else {
      const b = this.time;
      if (this.ab.a == null) {
        this.ab.a = Math.max(0, b - 30);
      }
      if (b <= this.ab.a + 0.5) { this.onNotice('B는 A보다 뒤에 있어야 해요.'); return; }
      this.ab.b = b;
      this.ab.active = true;   // B를 잡으면 바로 A↔B 반복 시작
    }
    this._emit();
  }

  clearAB() {
    this.ab = { a: null, b: null, active: false };
    this._emit();
  }

  toggleAB() {
    if (this.ab.b == null) {
      this.onNotice('먼저 A와 B를 잡아 주세요.');
      return;
    }
    this.ab.active = !this.ab.active;
    if (this.ab.active && (this.time < this.ab.a || this.time >= this.ab.b)) this.seek(this.ab.a);
    this._emit();
  }

  setAB(a, b) {
    this.ab = { a: Math.max(0, a || 0), b: b == null ? null : b, active: b != null };
    this._emit();
  }

  /** 저장된 구간 재생 — A로 이동해 A↔B 무한 반복 (B가 없으면 A로 이동) */
  playSegment(seg) {
    if (!this.current) return;
    if (seg.b != null && seg.b > seg.a) {
      this.ab = { a: seg.a, b: seg.b, active: true };
      this.seek(seg.a);
    } else {
      this.ab = { a: seg.a, b: null, active: false };
      this.seek(seg.a);
    }
    this.play();
    this._emit();
  }

  /* ---------------- sleep timer ---------------- */
  setSleep(minutes) {
    if (!minutes || minutes === 'off') {
      this.sleep = { mode: null, minutes: 0, endsAt: 0 };
    } else if (minutes === 'track') {
      this.sleep = { mode: 'track', minutes: 0, endsAt: 0 };
    } else {
      this.sleep = { mode: 'min', minutes: Number(minutes), endsAt: Date.now() + Number(minutes) * 60_000 };
    }
    this._emit();
    this._startTimer();
  }

  sleepRemaining() {
    if (this.sleep.mode !== 'min') return 0;
    return Math.max(0, this.sleep.endsAt - Date.now());
  }

  _startTimer() {
    if (this._timer) return;
    if (this.sleep.mode !== 'min') return;
    this._timer = setInterval(() => {
      if (this.sleep.mode !== 'min') { clearInterval(this._timer); this._timer = 0; return; }
      if (Date.now() >= this.sleep.endsAt) {
        this.pause();
        this.sleep = { mode: null, minutes: 0, endsAt: 0 };
        this.onNotice('수면 타이머로 재생을 멈췄어요.');
        clearInterval(this._timer); this._timer = 0;
        this._emit();
      } else {
        this.dispatchEvent(new CustomEvent('tick'));
      }
    }, 1000);
  }

  /* ---------------- loop / progress ---------------- */
  _startLoop() {
    if (this._raf) return;
    const step = () => {
      if (this._destroyed) return;
      this._tick();
      this._raf = requestAnimationFrame(step);
    };
    this._raf = requestAnimationFrame(step);
  }
  _stopLoop() {
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
  }

  _tick() {
    if (!this.current) return;
    const { a, b, active } = this.ab;
    if (active && a != null && b != null) {
      if (this.time >= b) this.seek(a);
    }
    this.dispatchEvent(new CustomEvent('time'));

    const nowMs = Date.now();
    if (nowMs - this._lastSave > 5000 && !this.audio.paused) {
      this._lastSave = nowMs;
      this._savePosition();
    }
    if (nowMs - this._lastPosState > 1000) {
      this._lastPosState = nowMs;
      this._syncPositionState();
    }
  }

  _syncPositionState() {
    if (!('mediaSession' in navigator) || typeof navigator.mediaSession.setPositionState !== 'function') return;
    const d = this.duration;
    if (!Number.isFinite(d) || d <= 0) return;
    try {
      navigator.mediaSession.setPositionState({
        duration: d,
        playbackRate: this.rate || 1,
        position: Math.min(Math.max(0, this.time), d),
      });
    } catch {}
  }

  _savePosition(silent = false) {
    if (!this.current) return;
    const t = this.time;
    const d = this.duration;
    if (!silent && t <= 0) return;
    this.onPosition(this.current.track, t, d);
  }

  _onEnded() {
    this._savePosition(true);
    if (this.sleep.mode === 'track') {
      this.sleep = { mode: null, minutes: 0, endsAt: 0 };
      this._emit();
      return;
    }
    if (this.ab.active && this.ab.a != null && this.ab.b != null) {
      this.seek(this.ab.a);
      this.play();
      return;
    }
    if (this.repeat === 'one') { this.seek(0); this.play(); return; }
    if (this.index + 1 < this.queue.length) { this.next(); return; }
    if (this.repeat === 'all' && this.queue.length) { this.index = 0; this._loadCurrent({ autoplay: true }); return; }
    this._emit();
    this.dispatchEvent(new CustomEvent('finished'));
  }

  _onError() {
    const item = this.current;
    if (!item) return;
    // 1) 재생 캐시 블롭이 깨졌으면 스트리밍으로 한 번 더
    if (this._srcKind === 'cache') {
      this._srcKind = 'stream';
      try {
        const url = this.resolver.url(item.source, item.track);
        if (url) {
          const wasPlaying = !this.audio.paused;
          this.audio.src = url;
          this.audio.load();
          this._pending = { seekTo: this.time || 0, autoplay: wasPlaying };
          return;
        }
      } catch {}
    }
    if (this._usingBlob) {
      this.onNotice('이 파일을 재생할 수 없어요. 형식을 확인해 주세요.');
      return;
    }
    const pendingSeek = this.time || this._pending?.seekTo || 0;
    this._usingBlob = true;
    this._srcKind = 'blob';
    this.onNotice('스트리밍이 막혀 파일을 내려받아 재생해요…');
    Promise.resolve()
      .then(() => this.resolver.blob(item.source, item.track))
      .then((blob) => {
        if (!blob || !blob.size) throw new Error('빈 파일이에요.');
        const url = URL.createObjectURL(blob);
        this._blobUrls.push(url);
        if (this._blobUrls.length > 6) {
          const old = this._blobUrls.shift();
          try { URL.revokeObjectURL(old); } catch {}
        }
        if (this.current !== item) return;
        const wasPlaying = !this.audio.paused || (this._pending?.autoplay !== false);
        this.audio.src = url;
        this.audio.load();
        this._pending = { seekTo: pendingSeek, autoplay: wasPlaying };
        this._emit();
      })
      .catch((e) => {
        this.onNotice('재생에 실패했어요. ' + (e?.message || '연결을 확인해 주세요.'));
      });
  }

  _setupMediaSession() {
    try {
      navigator.mediaSession.setActionHandler('play', () => this.play());
      navigator.mediaSession.setActionHandler('pause', () => this.pause());
      navigator.mediaSession.setActionHandler('previoustrack', () => this.prev());
      navigator.mediaSession.setActionHandler('nexttrack', () => this.next({ manual: true }));
      navigator.mediaSession.setActionHandler('seekbackward', (d) => this.skip(-(d?.seekOffset || 10)));
      navigator.mediaSession.setActionHandler('seekforward', (d) => this.skip(d?.seekOffset || 10));
      navigator.mediaSession.setActionHandler('seekto', (d) => { if (d?.seekTime != null) this.seek(d.seekTime); });
    } catch {}
  }

  updateMediaMeta({ title, artist, artwork }) {
    if (!('mediaSession' in navigator)) return;
    try {
      let art = [];
      if (Array.isArray(artwork)) art = artwork.filter((a) => a && a.src);
      else if (artwork) art = [{ src: artwork, sizes: '512x512' }];
      navigator.mediaSession.metadata = new MediaMetadata({
        title: title || 'TRACK DECK',
        artist: artist || '',
        album: 'TRACK DECK',
        artwork: art,
      });
    } catch {}
  }

  destroy() {
    this._destroyed = true;
    this._stopLoop();
    if (this._timer) clearInterval(this._timer);
    for (const u of this._blobUrls) { try { URL.revokeObjectURL(u); } catch {} }
  }
}

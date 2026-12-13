/* «Песенное лото» — музыкальное бинго для компании.
   Один экран ведущего с плеером, билеты — на телефонах по ссылке или на бумаге. */
(() => {
  'use strict';

  // ---------- хранилище ----------
  const LS_GAME = 'loto:game:v1';
  const LS_PREFS = 'loto:prefs:v1';
  const LS_TICKET = 'loto:ticket:'; // + код игры

  function load(key, fallback) {
    try {
      const v = JSON.parse(localStorage.getItem(key));
      return v == null ? fallback : v;
    } catch (e) {
      return fallback;
    }
  }
  function save(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (e) { /* приватный режим — играем без сохранения */ }
  }

  // ---------- константы ----------
  const AUDIO_RE = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|webm)$/i;
  const SIZES = [
    { n: 3, min: 12 },
    { n: 4, min: 20 },
    { n: 5, min: 30 },
  ];
  const MIN_SONGS = SIZES[0].min;
  const MAX_TICKETS = 99;
  const MAX_NO = 999;
  const FRAG_STARTS = [0, 30, 60];
  const REVEALS = [
    { value: 'now', label: 'Сразу' },
    { value: 'after', label: 'После фрагмента' },
    { value: 'manual', label: 'Вручную' },
  ];
  const STAGES = [
    { name: 'Линия', goal: 'одна линия', test: (i) => i.count >= 1 },
    { name: 'Две линии', goal: 'две линии', test: (i) => i.count >= 2 },
    { name: 'Весь билет', goal: 'весь билет', test: (i) => i.full },
  ];

  // ---------- состояние ----------
  const prefs = Object.assign(
    { sound: true, size: 4, tickets: 6, fragment: 30, fragStart: 30, reveal: 'after', hall: [] },
    load(LS_PREFS, {}),
  );
  if (!SIZES.some((s) => s.n === prefs.size)) prefs.size = 4;
  if (!(prefs.tickets >= 2 && prefs.tickets <= MAX_TICKETS)) prefs.tickets = 6;
  if (![15, 20, 30, 45].includes(prefs.fragment)) prefs.fragment = 30;
  if (!FRAG_STARTS.includes(prefs.fragStart)) prefs.fragStart = 30;
  if (!REVEALS.some((r) => r.value === prefs.reveal)) prefs.reveal = 'after';
  if (!Array.isArray(prefs.hall)) prefs.hall = [];

  let game = load(LS_GAME, null);
  if (game && !(game.seed && Array.isArray(game.songs) && Array.isArray(game.played) && Array.isArray(game.queue))) game = null;

  let tracks = [];
  let tracksState = 'loading'; // loading | ok

  const ui = { screen: 'home', modal: null, sub: null, checkNo: 1, winName: '', hint: false, link: null, copied: false, qrBig: false };
  const run = { wake: null, copyTimer: 0 };
  const tk = { data: null, err: '', st: null }; // билет на телефоне игрока

  function persist() {
    save(LS_PREFS, prefs);
    if (game) save(LS_GAME, game);
    else {
      try { localStorage.removeItem(LS_GAME); } catch (e) { /* noop */ }
    }
  }

  // ---------- утилиты ----------
  const app = document.getElementById('app');
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);

  function plural(n, one, few, many) {
    const a = Math.abs(n) % 100;
    const b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b === 1) return one;
    if (b >= 2 && b <= 4) return few;
    return many;
  }
  const nSongs = (n) => `${n} ${plural(n, 'песня', 'песни', 'песен')}`;
  const nTickets = (n) => `${n} ${plural(n, 'билет', 'билета', 'билетов')}`;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function fmtTime(sec) {
    if (!isFinite(sec) || sec < 0) return '–:––';
    const s = Math.floor(sec);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }
  function shuffled(list) {
    const a = list.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // ---------- билеты ----------
  // Билет однозначно задаётся кодом игры, номером тура и номером билета:
  // телефон игрока и экран ведущего собирают его одинаково, без сервера.
  function hashStr(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  function rng(seed) {
    let a = seed;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  /** Номера песен в клетках билета, слева направо и сверху вниз. */
  function ticketCells(seed, round, no, total, n) {
    const rnd = rng(hashStr(`${seed}:${round}:${no}`));
    const idx = Array.from({ length: total }, (_, i) => i);
    const k = n * n;
    for (let i = 0; i < k; i++) {
      const j = i + Math.floor(rnd() * (total - i));
      [idx[i], idx[j]] = [idx[j], idx[i]];
    }
    return idx.slice(0, k);
  }
  /** Сколько строк и столбцов закрыто; on(pos) — закрыта ли клетка. */
  function lineInfo(n, on) {
    const hit = new Set();
    let count = 0;
    let total = 0;
    for (let p = 0; p < n * n; p++) if (on(p)) total++;
    for (let a = 0; a < n; a++) {
      const row = Array.from({ length: n }, (_, b) => a * n + b);
      const col = Array.from({ length: n }, (_, b) => b * n + a);
      for (const line of [row, col]) {
        if (line.every(on)) {
          count++;
          line.forEach((p) => hit.add(p));
        }
      }
    }
    return { count, hit, total, full: total === n * n };
  }
  function ticketHtml(cells, songs, n, on, act) {
    const info = lineInfo(n, on);
    return `
      <div class="ticket" style="--n:${n}">${cells.map((si, pos) => {
        const s = songs[si] || { title: '?', artist: '' };
        const cls = `cell${on(pos) ? ' on' : ''}${info.hit.has(pos) ? ' line' : ''}`;
        const inner = `<b>${esc(s.title)}</b>${s.artist ? `<span>${esc(s.artist)}</span>` : ''}`;
        return act
          ? `<button class="${cls}" data-act="${act}" data-pos="${pos}" aria-pressed="${on(pos)}">${inner}</button>`
          : `<div class="${cls}">${inner}</div>`;
      }).join('')}
      </div>`;
  }

  // ---------- ссылка на билеты ----------
  const b64u = {
    enc(bytes) {
      let s = '';
      for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
      return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    },
    dec(str) {
      const s = atob(str.replace(/-/g, '+').replace(/_/g, '/'));
      const out = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
      return out;
    },
  };
  async function pipe(bytes, stream) {
    const res = new Response(new Blob([bytes]).stream().pipeThrough(stream));
    return new Uint8Array(await res.arrayBuffer());
  }
  // Список песен едет прямо в ссылке: сжимаем, если браузер умеет.
  async function packLink(obj) {
    const raw = new TextEncoder().encode(JSON.stringify(obj));
    if (window.CompressionStream) {
      try {
        const z = await pipe(raw, new CompressionStream('deflate-raw'));
        if (z.length < raw.length) return `z${b64u.enc(z)}`;
      } catch (e) { /* без сжатия */ }
    }
    return `u${b64u.enc(raw)}`;
  }
  async function unpackLink(str) {
    const bytes = b64u.dec(str.slice(1));
    let raw = bytes;
    if (str[0] === 'z') {
      if (!window.DecompressionStream) throw new Error('old-browser');
      raw = await pipe(bytes, new DecompressionStream('deflate-raw'));
    } else if (str[0] !== 'u') throw new Error('bad-link');
    return JSON.parse(new TextDecoder().decode(raw));
  }
  function ensureLink() {
    if (!game) return;
    if (ui.link && ui.link.seed === game.seed) return;
    const link = { seed: game.seed, url: '', qr: null };
    ui.link = link;
    const payload = {
      v: 1,
      s: game.seed,
      n: game.size,
      t: game.songs.map((s) => (s.artist ? [s.title, s.artist] : [s.title])),
    };
    packLink(payload).then((packed) => {
      link.url = `${location.href.split('#')[0]}#t=${packed}`;
      link.qr = window.QR ? window.QR.svg(link.url) : null;
      if (ui.link === link && ui.screen === 'game') render();
    });
  }

  // ---------- звук, вибрация, экран ----------
  let actx = null;
  function tone(freq, dur, opts) {
    if (!prefs.sound) return;
    const o = Object.assign({ type: 'sine', vol: 0.2, at: 0 }, opts);
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      actx = actx || new AC();
      if (actx.state === 'suspended') actx.resume();
      const osc = actx.createOscillator();
      const gain = actx.createGain();
      const t = actx.currentTime + o.at;
      osc.type = o.type;
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(o.vol, t + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(gain).connect(actx.destination);
      osc.start(t);
      osc.stop(t + dur + 0.03);
    } catch (e) { /* звук не обязателен */ }
  }
  const sfx = {
    tap: () => tone(520, 0.05, { type: 'triangle', vol: 0.08 }),
    mark: () => tone(784, 0.07, { type: 'triangle', vol: 0.12 }),
    win: () => [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.22, { at: i * 0.11, type: 'triangle' })),
  };
  function buzz(pattern) {
    try { if (navigator.vibrate) navigator.vibrate(pattern); } catch (e) { /* noop */ }
  }
  async function wakeOn() {
    try {
      if (navigator.wakeLock && !run.wake) run.wake = await navigator.wakeLock.request('screen');
    } catch (e) { /* noop */ }
  }
  function wakeOff() {
    try { if (run.wake) run.wake.release(); } catch (e) { /* noop */ }
    run.wake = null;
  }

  // ---------- конфетти ----------
  const fx = document.getElementById('fx');
  const fxState = { parts: [], raf: 0 };
  function confetti(amount) {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const ctx = fx.getContext('2d');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    fx.width = innerWidth * dpr;
    fx.height = innerHeight * dpr;
    const colors = ['#ff6000', '#700294', '#eb5d41', '#ffffff', '#000000'];
    for (let i = 0; i < amount; i++) {
      fxState.parts.push({
        x: fx.width * (0.2 + Math.random() * 0.6),
        y: fx.height * 0.35,
        vx: (Math.random() - 0.5) * 22 * dpr,
        vy: (-8 - Math.random() * 16) * dpr,
        s: (6 + Math.random() * 8) * dpr,
        r: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 0.4,
        c: colors[i % colors.length],
      });
    }
    if (fxState.raf) return;
    const step = () => {
      ctx.clearRect(0, 0, fx.width, fx.height);
      fxState.parts = fxState.parts.filter((p) => p.y < fx.height + 40);
      for (const p of fxState.parts) {
        p.vy += 0.55 * dpr;
        p.vx *= 0.99;
        p.x += p.vx;
        p.y += p.vy;
        p.r += p.vr;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.r);
        ctx.fillStyle = p.c;
        ctx.fillRect(-p.s / 2, -p.s / 3, p.s, p.s * 0.66);
        ctx.restore();
      }
      fxState.raf = fxState.parts.length ? requestAnimationFrame(step) : 0;
      if (!fxState.raf) ctx.clearRect(0, 0, fx.width, fx.height);
    };
    fxState.raf = requestAnimationFrame(step);
  }

  // ---------- плейлист ----------
  // Песни берём только с устройства: файлы лежат в IndexedDB этого браузера
  // и никуда не отправляются.
  const DB_NAME = 'intuition'; // имя осталось от первой версии игры, чтобы не терять уже загруженные песни
  const DB_STORE = 'tracks';
  let dbPromise = null;
  function db() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const rq = indexedDB.open(DB_NAME, 1);
        rq.onupgradeneeded = () => rq.result.createObjectStore(DB_STORE, { keyPath: 'name' });
        rq.onsuccess = () => resolve(rq.result);
        rq.onerror = () => reject(rq.error);
      });
    }
    return dbPromise;
  }
  function dbRun(mode, fn) {
    return db().then((d) => new Promise((resolve, reject) => {
      const tx = d.transaction(DB_STORE, mode);
      const rq = fn(tx.objectStore(DB_STORE));
      tx.oncomplete = () => resolve(rq ? rq.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    }));
  }

  function makeTrack(name, blob, saved) {
    const base = name.replace(/\.[^.]+$/, '');
    const m = base.match(/^(.+?)\s+[-–—]\s+(.+)$/);
    return {
      id: name,
      url: URL.createObjectURL(blob),
      saved,
      artist: m ? m[1].trim() : '',
      title: m ? m[2].trim() : base,
    };
  }
  const trackBy = (id) => (id ? tracks.find((t) => t.id === id) || null : null);
  const trackLabel = (t) => (t.artist ? `${t.artist} — ${t.title}` : t.title);
  const sortTracks = () => tracks.sort((a, b) => trackLabel(a).localeCompare(trackLabel(b), 'ru'));

  async function loadTracks() {
    try {
      const rows = await dbRun('readonly', (store) => store.getAll());
      for (const row of rows || []) {
        if (row && row.name && row.blob && !trackBy(row.name)) tracks.push(makeTrack(row.name, row.blob, true));
      }
      sortTracks();
    } catch (e) { /* хранилище недоступно — песни проживут до перезагрузки */ }
    tracksState = 'ok';
    const a = document.activeElement;
    const typing = a && app.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName);
    if (!typing && ui.screen !== 'ticket') render();
  }
  async function addFiles(list) {
    for (const f of Array.from(list || [])) {
      if (!(f.type || '').startsWith('audio/') && !AUDIO_RE.test(f.name)) continue;
      const name = f.name.normalize('NFC');
      if (trackBy(name)) continue;
      let saved = true;
      try {
        await dbRun('readwrite', (store) => store.put({ name, blob: f }));
      } catch (e) {
        saved = false;
      }
      tracks.push(makeTrack(name, f, saved));
    }
    sortTracks();
  }
  async function removeTrack(id) {
    const t = trackBy(id);
    if (!t) return;
    if (pl.key && pl.key.endsWith(`:${id}`)) {
      stopAudio();
      pl.key = null;
    }
    tracks = tracks.filter((x) => x !== t);
    URL.revokeObjectURL(t.url);
    try {
      await dbRun('readwrite', (store) => store.delete(id));
    } catch (e) { /* в хранилище его и не было */ }
  }

  // ---------- плеер ----------
  const audio = new Audio();
  audio.preload = 'auto';
  const pl = { key: null, mode: null, startAt: 0, fragEnd: 0, raf: 0, failed: false, autoplay: false, wantAuto: null, seeking: false };

  function stopAudio() {
    cancelAnimationFrame(pl.raf);
    pl.raf = 0;
    pl.fragEnd = 0;
    pl.autoplay = false;
    pl.seeking = false;
    if (!audio.paused) audio.pause();
    audio.volume = 1;
  }
  function fragStartPos() {
    const dur = isFinite(audio.duration) ? audio.duration : 0;
    if (!dur) return prefs.fragStart;
    return Math.min(prefs.fragStart, Math.max(0, dur - prefs.fragment - 1));
  }
  function loadTrack(key, track, mode, autoplay) {
    stopAudio();
    pl.key = key;
    pl.mode = mode;
    pl.failed = false;
    pl.autoplay = !!autoplay;
    pl.startAt = mode === 'frag' ? prefs.fragStart : 0;
    audio.src = track.url;
    audio.load();
    // play() зовём сразу, пока браузер помнит нажатие: иначе телефон не даст начать звук
    if (autoplay) audio.play().catch(() => {});
  }
  function mountPlayer() {
    const el = app.querySelector('[data-player]');
    if (!el) {
      if (ui.screen === 'playlist' && pl.key && pl.key.startsWith('preview:')) return;
      // на экране проверки билета песня продолжает играть
      if (ui.screen === 'game' && game && game.phase === 'play' && ui.sub === 'check') return;
      if (pl.key) {
        stopAudio();
        pl.key = null;
      }
      return;
    }
    const track = trackBy(el.dataset.file);
    if (!track) return;
    if (pl.key !== el.dataset.key) loadTrack(el.dataset.key, track, el.dataset.mode, pl.wantAuto === el.dataset.key);
    pl.wantAuto = null;
    syncPlayer();
  }
  function fragmentEnded() {
    if (ui.screen !== 'game' || !game || game.phase !== 'play') return;
    const cur = game.played[game.played.length - 1];
    if (prefs.reveal === 'after' && cur != null && !game.shown.includes(cur)) {
      game.shown.push(cur);
      persist();
      if (!ui.sub && !ui.modal) render();
    }
  }
  function fragCheck() {
    if (pl.mode !== 'frag' || !pl.fragEnd || audio.paused) return;
    const left = pl.fragEnd - audio.currentTime;
    if (left <= 0) {
      pl.fragEnd = 0;
      audio.pause();
      audio.volume = 1;
      fragmentEnded();
    } else {
      audio.volume = clamp(left / 1.5, 0, 1);
    }
  }
  function syncPlayer() {
    const btn = document.getElementById('pl-play');
    if (!btn) return;
    const playing = !audio.paused;
    btn.textContent = playing ? '❚❚' : '▶';
    btn.setAttribute('aria-label', playing ? 'Пауза' : 'Играть');
    btn.classList.toggle('on', playing);
    const dur = isFinite(audio.duration) ? audio.duration : 0;
    const seek = document.getElementById('pl-seek');
    if (seek) {
      if (dur) seek.max = String(dur);
      if (!pl.seeking) seek.value = String(audio.currentTime || 0);
      seek.style.setProperty('--fill', dur ? `${(audio.currentTime / dur) * 100}%` : '0%');
    }
    const cur = document.getElementById('pl-cur');
    if (cur) cur.textContent = fmtTime(audio.currentTime || 0);
    const d = document.getElementById('pl-dur');
    if (d) d.textContent = dur ? fmtTime(dur) : '–:––';
    const info = document.getElementById('pl-info');
    if (info) {
      if (pl.failed) info.textContent = 'не удалось открыть файл';
      else if (playing && pl.fragEnd) info.textContent = `осталось ${Math.max(0, Math.ceil(pl.fragEnd - audio.currentTime))} с`;
      else info.textContent = `фрагмент ${prefs.fragment} с`;
    }
  }
  function playerTick() {
    fragCheck();
    syncPlayer();
    pl.raf = audio.paused ? 0 : requestAnimationFrame(playerTick);
  }
  function startPlay() {
    audio.volume = 1;
    if (pl.mode === 'frag') pl.fragEnd = audio.currentTime + prefs.fragment;
    audio.play().catch(() => {});
  }
  function togglePlay() {
    if (!pl.key || pl.failed) return;
    if (audio.readyState < 1) {
      pl.autoplay = !pl.autoplay; // нажали раньше, чем файл открылся, — стартуем сами
      if (pl.autoplay) audio.play().catch(() => {});
      return;
    }
    if (audio.paused) startPlay();
    else {
      audio.pause();
      pl.fragEnd = 0;
      audio.volume = 1;
    }
  }
  function seekTo(sec) {
    const dur = isFinite(audio.duration) ? audio.duration : 0;
    const t = dur ? clamp(sec, 0, Math.max(0, dur - 0.25)) : Math.max(0, sec);
    try { audio.currentTime = t; } catch (e) { /* ещё не открылся */ }
    if (pl.mode === 'frag' && pl.fragEnd) pl.fragEnd = t + prefs.fragment;
    syncPlayer();
  }

  audio.addEventListener('loadedmetadata', () => {
    if (pl.startAt) {
      try { audio.currentTime = fragStartPos(); } catch (e) { /* noop */ }
      pl.startAt = 0;
    }
    if (pl.autoplay) {
      pl.autoplay = false;
      startPlay();
    }
    syncPlayer();
  });
  audio.addEventListener('play', () => {
    cancelAnimationFrame(pl.raf);
    pl.raf = requestAnimationFrame(playerTick);
    if (pl.mode === 'frag' && !pl.fragEnd && audio.readyState >= 1) pl.fragEnd = audio.currentTime + prefs.fragment;
    if (ui.screen === 'playlist') render();
  });
  audio.addEventListener('pause', () => {
    syncPlayer();
    if (ui.screen === 'playlist') render();
  });
  audio.addEventListener('ended', () => {
    const wasFrag = pl.mode === 'frag' && pl.fragEnd;
    pl.fragEnd = 0;
    audio.volume = 1;
    syncPlayer();
    if (wasFrag) fragmentEnded();
  });
  audio.addEventListener('timeupdate', () => {
    fragCheck();
    if (!pl.raf) syncPlayer();
  });
  audio.addEventListener('error', () => {
    if (!pl.key) return;
    pl.failed = true;
    syncPlayer();
  });

  // ---------- логика игры ----------
  function effSize() {
    if (tracks.length >= SIZES.find((s) => s.n === prefs.size).min) return prefs.size;
    const fit = SIZES.filter((s) => tracks.length >= s.min);
    return fit.length ? fit[fit.length - 1].n : 0;
  }
  function roundState(total) {
    return {
      queue: shuffled(Array.from({ length: total }, (_, i) => i)),
      played: [],
      shown: [],
      skipped: [],
      stage: 0,
      lastWin: null,
      backTo: null,
    };
  }
  function newGame() {
    const songs = tracks.map((t) => ({ id: t.id, title: t.title.slice(0, 60), artist: t.artist.slice(0, 40) }));
    game = Object.assign({
      seed: Math.random().toString(36).slice(2, 8) || 'pyloto',
      size: effSize(),
      tickets: prefs.tickets,
      songs,
      round: 1,
      phase: 'tickets',
      winners: [],
    }, roundState(songs.length));
    ui.sub = null;
    ui.hint = false;
    ui.link = null;
    ui.checkNo = 1;
  }
  const curSong = () => (game.played.length ? game.played[game.played.length - 1] : null);
  /** Берёт следующую песню, пропуская те, чьих файлов уже нет в плейлисте. */
  function nextSong() {
    while (game.queue.length) {
      const idx = game.queue.shift();
      if (trackBy(game.songs[idx].id)) {
        game.played.push(idx);
        if (prefs.reveal === 'now') game.shown.push(idx);
        return idx;
      }
      game.skipped.push(idx);
    }
    return null;
  }
  const cellsOf = (no) => ticketCells(game.seed, game.round, no, game.songs.length, game.size);
  function ticketInfo(no) {
    const cells = cellsOf(no);
    const played = new Set(game.played);
    const on = (pos) => played.has(cells[pos]);
    return { cells, on, info: lineInfo(game.size, on) };
  }
  function readyTickets() {
    const out = [];
    for (let no = 1; no <= game.tickets; no++) {
      if (STAGES[game.stage].test(ticketInfo(no).info)) out.push(no);
    }
    return out;
  }
  function award(no, name) {
    const stage = game.stage;
    const last = stage >= STAGES.length - 1;
    const win = { round: game.round, stage, ticket: no, name: name.trim().slice(0, 24) || `Билет №${no}` };
    game.winners.push(win);
    game.lastWin = win;
    prefs.hall.unshift({ name: win.name, stage, round: game.round });
    prefs.hall = prefs.hall.slice(0, 12);
    if (last) {
      game.phase = 'over';
      wakeOff();
    } else {
      game.stage += 1;
      game.phase = 'won';
    }
    sfx.win();
    confetti(last ? 220 : 120);
    buzz([80, 40, 160]);
  }

  // ---------- разметка: общее ----------
  function topbar(inner) {
    return `
      <header class="topbar"><div class="wrap wide topbar-in">
        <button class="brand" data-act="home" aria-label="В меню">
          <img src="img/logo.png" alt="" width="34" height="34">
          <span>PyLounge</span>
        </button>
        <div class="topbar-right">${inner || ''}</div>
      </div></header>`;
  }
  const soundBtn = () =>
    `<button class="icon-btn" data-act="sound" aria-label="${prefs.sound ? 'Выключить звуки игры' : 'Включить звуки игры'}" title="Звуки игры">${prefs.sound ? '🔊' : '🔇'}</button>`;
  function gameBar() {
    return topbar(`
      <span class="round-tag">Тур ${game.round}</span>
      ${soundBtn()}
      <button class="icon-btn" data-act="menu" aria-label="Меню" title="Меню">☰</button>`);
  }
  function chips(key, options, current) {
    return `<div class="chips">${options.map((o) => `
      <button class="chip${o.note ? ' tall' : ''}${o.value === current ? ' on' : ''}" data-act="set" data-key="${key}" data-val="${o.value}" aria-pressed="${o.value === current}" ${o.off ? 'disabled' : ''}>
        ${o.label}${o.note ? `<small>${o.note}</small>` : ''}
      </button>`).join('')}</div>`;
  }
  function stepper(act, value, min, max, label) {
    return `
      <div class="stepper" role="group" aria-label="${label}">
        <button class="round-btn" data-act="${act}" data-d="-1" aria-label="Меньше" ${value <= min ? 'disabled' : ''}>−</button>
        <span class="step-val">${value}</span>
        <button class="round-btn" data-act="${act}" data-d="1" aria-label="Больше" ${value >= max ? 'disabled' : ''}>+</button>
      </div>`;
  }
  function addBtn(label, cls) {
    return `
      <label class="btn ${cls || ''} file-btn" tabindex="0" role="button">
        ${label}
        <input type="file" accept="audio/*,.mp3,.m4a,.ogg,.wav,.flac" multiple data-ch="files" hidden>
      </label>`;
  }
  function winnersHtml(list) {
    return `
      <ul class="scores">${list.map((w) => `
        <li>
          <span class="place">${w.ticket}</span>
          <span class="pname">${esc(w.name)}</span>
          <span class="delta s${w.stage}">${STAGES[w.stage].name}</span>
        </li>`).join('')}
      </ul>`;
  }

  // ---------- разметка: меню ----------
  function hallHtml() {
    if (!prefs.hall.length) return '';
    return `
      <section class="group">
        <div class="hall-head"><h3 class="h3">Победители</h3><button class="swap" data-act="clearHall">очистить</button></div>
        <ul class="hall">${prefs.hall.slice(0, 6).map((h) => `
          <li><span>${h.stage >= 2 ? '🏆' : '🎟'} <b>${esc(h.name)}</b> · тур ${h.round}</span><b>${STAGES[h.stage] ? STAGES[h.stage].name : ''}</b></li>`).join('')}
        </ul>
      </section>`;
  }
  function tracksFoot() {
    if (tracksState === 'loading') return 'Загружаем плейлист…';
    if (!tracks.length) return 'Плейлист пуст — добавьте песни с устройства';
    return `В плейлисте ${nSongs(tracks.length)}`;
  }

  function viewHome() {
    const canResume = !!game;
    return `
      ${topbar(soundBtn())}
      <main class="wrap screen home">
        <div class="hero">
          <img class="hero-logo" src="img/logo.png" alt="PyLounge" width="132" height="132">
          <div class="badge">музыкальное бинго для компании</div>
          <h1 class="title">Песенное лото</h1>
          <p class="lead">Ведущий включает песню — вы ищете её в своём билете. Закрыли линию — кричите «Лото!»</p>
        </div>
        <div class="stack">
          ${canResume ? `<button class="btn primary" data-act="resume">Продолжить игру <small>тур ${game.round}</small></button>` : ''}
          <button class="btn ${canResume ? 'secondary' : 'primary'}" data-act="new">Новая игра</button>
          <div class="row">
            <button class="btn" data-act="rules">Правила</button>
            <button class="btn" data-act="playlist">Плейлист</button>
          </div>
        </div>
        ${hallHtml()}
        <p class="foot">Экран ведущего и билеты на телефонах · от 2 игроков или команд · ${tracksFoot()}</p>
      </main>`;
  }

  function viewRules() {
    return `
      ${topbar(soundBtn())}
      <main class="wrap screen">
        <h2 class="h">Правила</h2>
        <p class="lead-sm">Обычное лото, только вместо бочонков — песни. Нужен ведущий с ноутбуком и колонкой, игрокам — телефоны или распечатанные билеты.</p>
        <ol class="rules">
          <li><b>Плейлист.</b> Ведущий добавляет песни с устройства: минимум ${MIN_SONGS}, а для больших билетов — ${SIZES[1].min} или ${SIZES[2].min}.</li>
          <li><b>Билеты.</b> Игроки сканируют QR-код с экрана или открывают ссылку и вводят номер билета — у каждого свой. Билеты можно и распечатать.</li>
          <li><b>Песни.</b> Ведущий включает фрагменты в случайном порядке. Узнали песню и нашли её в билете — отмечайте клетку.</li>
          <li><b>«Лото!»</b> Закрыли строку или столбец — кричите. Ведущий выбирает номер билета, и игра сама проверяет, всё ли честно.</li>
          <li><b>Три этапа.</b> Сначала играем до первой линии, затем до двух линий, затем — до полностью закрытого билета. У каждого этапа свой победитель.</li>
          <li><b>Новый тур.</b> Билеты меняются у всех сразу: на телефоне достаточно переключить номер тура, ссылка остаётся той же.</li>
        </ol>
        <section class="card">
          <h3 class="h3">Советы ведущему</h3>
          <p>Диагонали линией не считаются. Если песню никто не узнал — откройте название кнопкой с глазом. А если кто-то проспал свою линию, загляните в «Подсказку ведущему».</p>
        </section>
        <button class="btn primary" data-act="new">Новая игра</button>
        <button class="btn" data-act="home">В меню</button>
      </main>`;
  }

  function viewPlaylist() {
    const playingKey = !audio.paused || pl.autoplay ? pl.key : null;
    const unsaved = tracks.some((t) => !t.saved);
    return `
      ${topbar(soundBtn())}
      <main class="wrap screen">
        <h2 class="h">Плейлист <span class="muted">${tracks.length || ''}</span></h2>
        <p class="lead-sm">Из этих песен собираются билеты. Файлы берутся с этого устройства и остаются в браузере — в интернет они не уходят.</p>
        ${tracks.length ? `
          <ul class="tracks">${tracks.map((t) => {
            const on = playingKey === `preview:${t.id}`;
            return `
              <li>
                <button class="round-btn${on ? ' on' : ''}" data-act="preview" data-file="${esc(t.id)}" aria-label="${on ? 'Пауза' : 'Слушать'}">${on ? '❚❚' : '▶'}</button>
                <div class="tr-text"><b>${esc(t.title)}</b><span>${esc(t.artist || 'без исполнителя')}${t.saved ? '' : ' · до перезагрузки'}</span></div>
                <button class="icon-btn dark" data-act="delTrack" data-file="${esc(t.id)}" aria-label="Убрать «${esc(t.title)}» из плейлиста">✕</button>
              </li>`;
          }).join('')}</ul>` : `<p class="empty-note">${tracksState === 'loading' ? 'Загружаем…' : `Пока пусто. Для игры нужно минимум ${nSongs(MIN_SONGS)}.`}</p>`}
        ${addBtn('＋ Добавить песни с устройства', 'secondary')}
        ${unsaved ? '<p class="err">Браузер не дал сохранить часть песен (так бывает в приватном режиме) — они пропадут после перезагрузки страницы.</p>' : ''}
        <p class="hint">Назовите файл «Исполнитель - Название.mp3» — так песня будет подписана в билетах. Песни сохраняются в этом браузере; на другом устройстве их нужно добавить заново.</p>
        <button class="btn" data-act="home">В меню</button>
      </main>`;
  }

  function viewSetup() {
    const n = effSize();
    const loading = tracksState === 'loading';
    return `
      ${topbar(soundBtn())}
      <main class="wrap screen setup">
        <h2 class="h">Новая игра</h2>

        <section class="group">
          <h3 class="h3">Песни <span class="muted">${loading ? '…' : (tracks.length ? nSongs(tracks.length) : 'пока нет')}</span></h3>
          ${addBtn('＋ Добавить песни с устройства', 'small')}
          <p class="hint">Чем больше песен, тем сильнее различаются билеты и тем дольше тур. Файлы остаются в этом браузере.</p>
        </section>

        <section class="group">
          <h3 class="h3">Размер билета</h3>
          ${chips('size', SIZES.map((s) => ({
            value: s.n, label: `${s.n}×${s.n}`, note: `от ${s.min} песен`, off: tracks.length < s.min,
          })), n)}
        </section>

        <section class="group">
          <h3 class="h3">Сколько билетов</h3>
          ${stepper('prefTickets', prefs.tickets, 2, MAX_TICKETS, 'Сколько билетов')}
          <p class="hint">По одному на игрока или команду. Число можно поменять и во время игры.</p>
        </section>

        <section class="group">
          <h3 class="h3">Фрагмент песни</h3>
          ${chips('fragment', [15, 20, 30, 45].map((v) => ({ value: v, label: `${v} с` })), prefs.fragment)}
        </section>

        <section class="group">
          <h3 class="h3">Откуда включать</h3>
          ${chips('fragStart', FRAG_STARTS.map((v) => ({ value: v, label: v ? `с ${fmtTime(v)}` : 'с начала' })), prefs.fragStart)}
        </section>

        <section class="group">
          <h3 class="h3">Название на экране</h3>
          ${chips('reveal', REVEALS, prefs.reveal)}
          <p class="hint">«Вручную» — угадываем только на слух, ведущий открывает название сам.</p>
        </section>

        <div class="sticky-cta">
          ${!loading && !n ? `<div class="deck">Нужно минимум ${nSongs(MIN_SONGS)}, сейчас ${tracks.length}</div>` : ''}
          <button class="btn primary" data-act="start" ${n ? '' : 'disabled'}>Создать игру →</button>
        </div>
      </main>`;
  }

  // ---------- разметка: игра ----------
  function viewTickets() {
    ensureLink();
    const link = ui.link;
    let qr;
    if (!link.url) qr = '<p class="hint center">Готовим ссылку…</p>';
    else if (!link.qr) qr = '<p class="empty-note">Плейлист слишком большой для QR-кода — отправьте игрокам ссылку.</p>';
    else qr = `<button class="qr" data-act="qrBig" aria-label="Показать QR-код крупно">${link.qr}</button>`;
    return `
      ${gameBar()}
      <main class="wrap screen">
        <div class="badge">Тур ${game.round} · билеты</div>
        <h2 class="h center">Раздайте билеты</h2>
        <p class="lead-sm center">Игроки сканируют код и вводят номер билета: от&nbsp;1 до&nbsp;${game.tickets}, у каждого свой.</p>
        ${qr}
        ${link.url ? `
          <input type="text" class="link-box" readonly value="${esc(link.url)}" aria-label="Ссылка на билеты" data-act="selectLink">
          <div class="row">
            <button class="btn small" data-act="copyLink">${ui.copied ? 'Скопировано ✓' : 'Скопировать ссылку'}</button>
            ${navigator.share ? '<button class="btn small" data-act="shareLink">Поделиться</button>' : '<button class="btn small" data-act="qrBig">QR крупно</button>'}
          </div>` : ''}

        <section class="group">
          <h3 class="h3">Сколько билетов</h3>
          ${stepper('gameTickets', game.tickets, 2, MAX_TICKETS, 'Сколько билетов')}
        </section>

        <section class="card">
          <h3 class="h3">Без телефонов</h3>
          <p>Билеты тура можно распечатать: ${nTickets(game.tickets)}, ${game.size}×${game.size}.</p>
          <button class="btn small" data-act="print">🖨 Распечатать билеты</button>
        </section>

        <button class="btn primary xl" data-act="play">${game.backTo || game.played.length ? 'К игре' : 'Начать тур'}</button>
      </main>`;
  }

  function historyHtml() {
    if (game.played.length < 2) return '';
    const cur = curSong();
    const items = game.played.map((idx, i) => ({ idx, no: i + 1 })).filter((x) => x.idx !== cur).reverse();
    return `
      <section class="group">
        <h3 class="h3 muted">Уже звучали</h3>
        <ol class="history">${items.map((x) => {
          const s = game.songs[x.idx];
          return `
            <li>
              <span class="num">${x.no}</span>
              ${game.shown.includes(x.idx)
                ? `<span class="hist-text"><b>${esc(s.title)}</b>${s.artist ? ` · ${esc(s.artist)}` : ''}</span>`
                : `<button class="swap" data-act="showSong" data-i="${x.idx}">название скрыто — показать</button>`}
            </li>`;
        }).join('')}
        </ol>
      </section>`;
  }

  function hintHtml() {
    if (!ui.hint) return '<button class="swap center-self" data-act="hint">Подсказка ведущему</button>';
    const ready = readyTickets();
    const stage = STAGES[game.stage].name;
    return `
      <section class="idea">
        <b>Подсказка ведущему.</b>
        ${ready.length
          ? `Этап «${stage}» уже собран: ${ready.map((n) => `билет №${n}`).join(', ')}.`
          : `Этап «${stage}» пока не собран ни в одном билете с 1 по ${game.tickets}.`}
        <button class="swap" data-act="hint">скрыть</button>
      </section>`;
  }

  function viewPlay() {
    const cur = curSong();
    const stage = STAGES[game.stage];
    const head = `
      ${gameBar()}
      <main class="wrap screen">
        <div class="badge">Этап ${game.stage + 1} из ${STAGES.length} · ${stage.name}</div>`;

    if (cur == null) {
      const empty = !game.queue.length;
      return `${head}
        <h2 class="who">${empty ? 'Песен не нашлось' : 'Все с билетами?'}</h2>
        <p class="lead center">${empty
          ? 'Файлы песен этой игры пропали из плейлиста. Добавьте их снова или начните новую игру.'
          : `Играем до первой линии — закрытой строки или столбца. В туре ${nSongs(game.queue.length)}.`}</p>
        ${empty ? '' : '<button class="btn primary xl" data-act="next">Включить первую песню</button>'}
        <button class="btn" data-act="tickets">Билеты и QR-код</button>
      </main>`;
    }

    const s = game.songs[cur];
    const t = trackBy(s.id);
    const shown = game.shown.includes(cur);
    const left = game.queue.length;
    return `${head}
        <p class="step">Песня ${game.played.length} · осталось ${left}</p>
        <section class="now${shown ? ' shown' : ''}">
          ${shown
            ? `<div class="now-title">${esc(s.title)}</div>${s.artist ? `<div class="now-artist">${esc(s.artist)}</div>` : ''}`
            : '<div class="now-title q">???</div><div class="now-artist">слушайте и ищите в билете</div>'}
        </section>
        ${t ? `
        <section class="player" data-player data-key="play:${game.round}:${game.played.length}:${esc(s.id)}" data-file="${esc(s.id)}" data-mode="frag">
          <input type="range" class="seek" id="pl-seek" data-in="seek" data-ch="seek" min="0" max="100" step="0.1" value="0" aria-label="Перемотка">
          <div class="pl-times"><span id="pl-cur">0:00</span><span id="pl-info"></span><span id="pl-dur">–:––</span></div>
          <div class="pl-ctrl">
            <button class="round-btn" data-act="replay" aria-label="Фрагмент ещё раз" title="Ещё раз">↺</button>
            <button class="play-btn" data-act="playToggle" id="pl-play" aria-label="Играть">▶</button>
            <button class="round-btn" data-act="toggleShow" aria-label="${shown ? 'Скрыть название' : 'Показать название'}" title="${shown ? 'Скрыть название' : 'Показать название'}">${shown ? '🙈' : '👁'}</button>
          </div>
        </section>` : '<p class="err">Файл этой песни пропал из плейлиста — включите следующую.</p>'}
        <div class="stack">
          ${left
            ? '<button class="btn primary" data-act="next">Следующая песня →</button>'
            : '<button class="btn primary" data-act="finish">Песни закончились — завершить тур</button>'}
          <button class="btn secondary" data-act="check">🙋 «Лото!» — проверить билет</button>
        </div>
        ${hintHtml()}
        ${historyHtml()}
      </main>`;
  }

  function viewCheck() {
    const no = ui.checkNo;
    const stage = STAGES[game.stage];
    const { cells, on, info } = ticketInfo(no);
    const ok = stage.test(info);
    const numbers = Array.from({ length: game.tickets }, (_, i) => i + 1);
    let verdict;
    if (ok) {
      verdict = `
        <div class="stamp ok">Лото!</div>
        <p class="lead center">Билет №${no}: ${stage.goal} — всё честно.</p>
        <input type="text" data-in="winName" maxlength="24" placeholder="Имя победителя (необязательно)" value="${esc(ui.winName)}" autocomplete="off" enterkeyhint="done">
        <button class="btn primary xl" data-act="award">Засчитать</button>`;
    } else {
      const need = game.stage === STAGES.length - 1
        ? `закрыто ${info.total} из ${game.size * game.size}`
        : `закрытых линий — ${info.count}, нужно ${game.stage + 1}`;
      verdict = `
        <div class="stamp no">Рано</div>
        <p class="lead center">Билет №${no}: ${need}.</p>
        <p class="hint center">Закрашены только те песни, которые уже звучали в этом туре.</p>`;
    }
    return `
      ${gameBar()}
      <main class="wrap screen">
        <div class="badge">Проверка · ${stage.name}</div>
        <h2 class="h center">Номер билета</h2>
        <div class="nums">${numbers.map((n) => `
          <button class="chip${n === no ? ' on' : ''}" data-act="checkNo" data-val="${n}" aria-pressed="${n === no}">${n}</button>`).join('')}
        </div>
        <label class="other-no">Другой номер
          <input type="number" inputmode="numeric" min="1" max="${MAX_NO}" data-ch="checkOther" value="${no > game.tickets ? no : ''}" placeholder="№">
        </label>
        ${ticketHtml(cells, game.songs, game.size, on)}
        ${verdict}
        <button class="btn" data-act="back">← Назад к игре</button>
      </main>`;
  }

  function viewWon() {
    const w = game.lastWin || { name: '', ticket: 0, stage: 0 };
    return `
      ${gameBar()}
      <main class="wrap screen center-col">
        <div class="crown">🎟</div>
        <div class="stamp ok">${STAGES[w.stage].name}</div>
        <h2 class="who">${esc(w.name)}</h2>
        <p class="lead center">Билет №${w.ticket} забирает этап. Отметки в билетах не стираем — играем дальше.</p>
        <p class="delta-line">Дальше: ${STAGES[game.stage].name.toLowerCase()}</p>
        <button class="btn primary xl" data-act="resumePlay">Продолжить</button>
      </main>`;
  }

  function viewOver() {
    const mine = game.winners.filter((w) => w.round === game.round);
    const top = mine.find((w) => w.stage === STAGES.length - 1);
    return `
      ${gameBar()}
      <main class="wrap screen final">
        <div class="crown">${top ? '🏆' : '🎶'}</div>
        <h2 class="title sm">${top ? esc(top.name) : 'Тур окончен'}</h2>
        <p class="lead center">${top
          ? `Билет №${top.ticket} закрыт полностью — тур ${game.round} за ним. Прозвучало: ${nSongs(game.played.length)}.`
          : `Полный билет никто не собрал. Прозвучало: ${nSongs(game.played.length)}.`}</p>
        ${mine.length ? `<section class="group"><h3 class="h3">Победители тура</h3>${winnersHtml(mine)}</section>` : ''}
        <button class="btn primary" data-act="nextRound">Следующий тур — новые билеты</button>
        <button class="btn" data-act="new">Новая игра с другим плейлистом</button>
        <button class="btn" data-act="quit">В меню</button>
      </main>`;
  }

  function viewModal() {
    if (ui.qrBig && ui.link && ui.link.qr) {
      return `
        <div class="modal qr-modal" data-act="qrClose">
          <div class="qr-full">${ui.link.qr}</div>
        </div>`;
    }
    if (ui.modal !== 'menu' || !game) return '';
    return `
      <div class="modal" data-act="closeModal">
        <div class="modal-card" role="dialog" aria-label="Меню">
          <h3 class="h3">Пауза · тур ${game.round}</h3>
          <p class="hint">Игра сохраняется в браузере — можно выйти и вернуться с главного экрана.</p>
          <button class="btn primary" data-act="closeModal">Играть дальше</button>
          ${game.phase === 'tickets' ? '' : '<button class="btn" data-act="tickets">Билеты и QR-код</button>'}
          ${game.phase === 'play' || game.phase === 'won' ? '<button class="btn" data-act="finish">Завершить тур</button>' : ''}
          <button class="btn" data-act="quit">Выйти в меню</button>
          <button class="btn" data-act="drop">Завершить игру</button>
        </div>
      </div>`;
  }

  // ---------- разметка: билет игрока ----------
  function tkBar() {
    return `
      <header class="topbar"><div class="wrap topbar-in">
        <a class="brand" href="${esc(location.href.split('#')[0])}" aria-label="PyLounge">
          <img src="img/logo.png" alt="" width="34" height="34">
          <span>PyLounge</span>
        </a>
        <div class="topbar-right"><span class="round-tag">Песенное лото</span></div>
      </div></header>`;
  }
  const tkKey = () => `${tk.st.round}:${tk.st.no}`;
  function viewTicket() {
    if (tk.err) {
      return `
        ${tkBar()}
        <main class="wrap screen center-col">
          <div class="badge">Билет не открылся</div>
          <p class="lead center">${esc(tk.err)}</p>
        </main>`;
    }
    if (!tk.data) return `${tkBar()}<main class="wrap screen center-col"><p class="lead center">Открываем билет…</p></main>`;
    const st = tk.st;
    if (!st.no) {
      return `
        ${tkBar()}
        <main class="wrap screen center-col">
          <div class="badge">Ваш билет</div>
          <h2 class="h center">Какой у вас номер?</h2>
          <p class="center soft">Номер называет ведущий. У каждого игрока он свой — по нему проверяют победу.</p>
          <input type="number" class="big-no" id="tk-no" inputmode="numeric" min="1" max="${MAX_NO}" placeholder="№" aria-label="Номер билета" enterkeyhint="go">
          <button class="btn primary xl" data-act="tkOpen">Открыть билет</button>
        </main>`;
    }
    const d = tk.data;
    const cells = ticketCells(d.s, st.round, st.no, d.songs.length, d.n);
    const marks = new Set(st.marks[tkKey()] || []);
    const on = (pos) => marks.has(pos);
    const info = lineInfo(d.n, on);
    let banner = '<p class="tk-status">Услышали песню — нажмите на неё в билете</p>';
    if (info.full) banner = '<p class="tk-status win">Весь билет закрыт! Кричите «Лото!»</p>';
    else if (info.count) banner = `<p class="tk-status win">${info.count === 1 ? 'Есть линия' : `Линий: ${info.count}`}! Кричите «Лото!»</p>`;
    return `
      ${tkBar()}
      <main class="wrap screen tk">
        <div class="tk-head">
          <div class="tk-no"><span>Билет</span><b>№${st.no}</b></div>
          <div class="tk-round">
            <span>Тур</span>
            ${stepper('tkRound', st.round, 1, 99, 'Номер тура')}
          </div>
        </div>
        ${banner}
        ${ticketHtml(cells, d.songs, d.n, on, 'tkMark')}
        <p class="hint center">Закрыто ${info.total} из ${d.n * d.n}. Ведущий проверит билет по номеру, так что отмечайте честно.</p>
        <div class="row">
          <button class="btn small" data-act="tkReset" ${marks.size ? '' : 'disabled'}>Стереть отметки</button>
          <button class="btn small" data-act="tkChange">Другой билет</button>
        </div>
      </main>`;
  }
  async function openTicket() {
    const m = location.hash.match(/^#t=([A-Za-z0-9_-]+)/);
    if (!m) return false;
    ui.screen = 'ticket';
    tk.data = null;
    tk.err = '';
    render();
    try {
      const obj = await unpackLink(m[1]);
      const songs = (obj.t || []).map((x) => ({ title: String(x[0] || '?'), artist: String(x[1] || '') }));
      const n = Number(obj.n);
      if (!obj.s || !SIZES.some((s) => s.n === n) || songs.length < n * n) throw new Error('bad-link');
      tk.data = { s: String(obj.s), n, songs };
      const st = load(LS_TICKET + tk.data.s, null);
      tk.st = st && typeof st === 'object' ? st : {};
      tk.st.no = Number(tk.st.no) || 0;
      tk.st.round = Number(tk.st.round) || 1;
      if (!tk.st.marks || typeof tk.st.marks !== 'object') tk.st.marks = {};
      wakeOn();
    } catch (e) {
      tk.err = e && e.message === 'old-browser'
        ? 'Этот браузер слишком старый для ссылки-билета. Попросите у ведущего бумажный билет.'
        : 'Ссылка повреждена или скопирована не целиком. Отсканируйте QR-код ещё раз.';
    }
    render();
    return true;
  }
  const tkSave = () => save(LS_TICKET + tk.data.s, tk.st);

  // ---------- печать ----------
  function printTickets() {
    let html = '';
    for (let no = 1; no <= game.tickets; no++) {
      html += `
        <section class="p-ticket">
          <header><b>Песенное лото</b><span>Тур ${game.round} · билет №${no}</span></header>
          ${ticketHtml(cellsOf(no), game.songs, game.size, () => false)}
          <footer>Услышали песню — зачеркните. Закрыли строку или столбец — кричите «Лото!» · PyLounge</footer>
        </section>`;
    }
    document.getElementById('print').innerHTML = html;
    window.print();
  }

  function render() {
    let html;
    let dark = false;
    if (ui.screen === 'ticket') html = viewTicket();
    else if (ui.screen === 'game' && game) {
      if (game.phase === 'play' && ui.sub === 'check') html = viewCheck();
      else {
        const views = { tickets: viewTickets, play: viewPlay, won: viewWon, over: viewOver };
        html = (views[game.phase] || viewTickets)();
      }
      dark = game.phase === 'play' || game.phase === 'won';
    } else if (ui.screen === 'setup') html = viewSetup();
    else if (ui.screen === 'rules') html = viewRules();
    else if (ui.screen === 'playlist') html = viewPlaylist();
    else html = viewHome();
    document.body.classList.toggle('dark', dark);
    app.innerHTML = html + (ui.screen === 'ticket' ? '' : viewModal());
    mountPlayer();
  }

  // ---------- действия ----------
  function go(screen) {
    if (ui.screen === 'playlist' && screen !== 'playlist') {
      stopAudio();
      pl.key = null;
    }
    ui.screen = screen;
    ui.modal = null;
    ui.qrBig = false;
    ui.sub = null;
    if (screen === 'game' && game && game.phase !== 'over') wakeOn();
    else wakeOff();
    persist();
    render();
    window.scrollTo(0, 0);
  }
  function step() {
    ui.modal = null;
    persist();
    render();
    window.scrollTo(0, 0);
  }

  const actions = {
    home: () => go('home'),
    rules: () => go('rules'),
    playlist: () => go('playlist'),
    new: () => go('setup'),
    resume: () => go('game'),
    quit: () => go('home'),
    drop: () => { game = null; go('home'); },
    sound: () => {
      prefs.sound = !prefs.sound;
      persist();
      if (prefs.sound) sfx.tap();
      render();
    },
    menu: () => { ui.modal = 'menu'; render(); },
    closeModal: (el, e) => {
      if (el.classList.contains('modal') && e.target !== el) return;
      ui.modal = null;
      render();
    },
    clearHall: () => { prefs.hall = []; persist(); render(); },

    // настройка
    set: (el) => {
      const raw = el.dataset.val;
      prefs[el.dataset.key] = /^\d+$/.test(raw) ? Number(raw) : raw;
      persist();
      render();
    },
    prefTickets: (el) => {
      prefs.tickets = clamp(prefs.tickets + Number(el.dataset.d), 2, MAX_TICKETS);
      persist();
      render();
    },
    start: () => {
      if (!effSize()) return;
      sfx.tap();
      newGame();
      go('game');
    },

    // билеты
    tickets: () => {
      ui.sub = null;
      if (game.phase !== 'tickets') {
        game.backTo = game.phase;
        game.phase = 'tickets';
      }
      step();
    },
    gameTickets: (el) => {
      game.tickets = clamp(game.tickets + Number(el.dataset.d), 2, MAX_TICKETS);
      prefs.tickets = game.tickets;
      persist();
      render();
    },
    selectLink: (el) => el.select(),
    copyLink: async () => {
      if (!ui.link || !ui.link.url) return;
      try {
        await navigator.clipboard.writeText(ui.link.url);
      } catch (e) {
        const box = app.querySelector('.link-box');
        if (box) {
          box.select();
          try { document.execCommand('copy'); } catch (err) { /* останется выделенной */ }
        }
      }
      ui.copied = true;
      render();
      clearTimeout(run.copyTimer);
      run.copyTimer = setTimeout(() => {
        ui.copied = false;
        if (ui.screen === 'game' && game && game.phase === 'tickets') render();
      }, 2000);
    },
    shareLink: () => {
      if (!ui.link || !ui.link.url || !navigator.share) return;
      navigator.share({ title: 'Песенное лото — билет', url: ui.link.url }).catch(() => {});
    },
    qrBig: () => { ui.qrBig = true; render(); },
    qrClose: () => { ui.qrBig = false; render(); },
    print: () => printTickets(),
    play: () => {
      game.phase = game.backTo || 'play';
      game.backTo = null;
      step();
    },

    // тур
    next: () => {
      const idx = nextSong();
      if (idx != null) {
        pl.wantAuto = `play:${game.round}:${game.played.length}:${game.songs[idx].id}`;
        sfx.tap();
      }
      step();
    },
    replay: () => {
      seekTo(fragStartPos());
      if (audio.paused) startPlay();
      else pl.fragEnd = audio.currentTime + prefs.fragment;
    },
    playToggle: () => togglePlay(),
    toggleShow: () => {
      const cur = curSong();
      if (cur == null) return;
      const at = game.shown.indexOf(cur);
      if (at >= 0) game.shown.splice(at, 1);
      else game.shown.push(cur);
      persist();
      render();
    },
    showSong: (el) => {
      const idx = Number(el.dataset.i);
      if (!game.shown.includes(idx)) game.shown.push(idx);
      persist();
      render();
    },
    hint: () => { ui.hint = !ui.hint; render(); },
    check: () => {
      ui.sub = 'check';
      ui.winName = '';
      render();
      window.scrollTo(0, 0);
    },
    checkNo: (el) => {
      ui.checkNo = Number(el.dataset.val);
      ui.winName = '';
      render();
    },
    back: () => { ui.sub = null; render(); window.scrollTo(0, 0); },
    award: () => {
      if (!STAGES[game.stage].test(ticketInfo(ui.checkNo).info)) return;
      award(ui.checkNo, ui.winName);
      ui.sub = null;
      ui.hint = false;
      step();
    },
    resumePlay: () => { game.phase = 'play'; step(); },
    finish: () => {
      game.phase = 'over';
      ui.sub = null;
      wakeOff();
      step();
    },
    nextRound: () => {
      game.round += 1;
      Object.assign(game, roundState(game.songs.length), { phase: 'tickets' });
      ui.hint = false;
      ui.checkNo = 1;
      wakeOn();
      step();
    },

    // плейлист
    delTrack: async (el) => {
      await removeTrack(el.dataset.file);
      render();
    },
    preview: (el) => {
      const t = trackBy(el.dataset.file);
      if (!t) return;
      const key = `preview:${t.id}`;
      if (pl.key === key) {
        if (audio.paused) audio.play().catch(() => {});
        else audio.pause();
        return;
      }
      loadTrack(key, t, 'preview', true);
      render();
    },

    // билет игрока
    tkOpen: () => {
      const input = document.getElementById('tk-no');
      const no = Math.floor(Number(input && input.value));
      if (!(no >= 1 && no <= MAX_NO)) {
        if (input) input.focus();
        return;
      }
      tk.st.no = no;
      tkSave();
      render();
      window.scrollTo(0, 0);
    },
    tkChange: () => { tk.st.no = 0; tkSave(); render(); },
    tkRound: (el) => {
      tk.st.round = clamp(tk.st.round + Number(el.dataset.d), 1, 99);
      tkSave();
      render();
    },
    tkMark: (el) => {
      const pos = Number(el.dataset.pos);
      const key = tkKey();
      const marks = new Set(tk.st.marks[key] || []);
      const n = tk.data.n;
      const before = lineInfo(n, (p) => marks.has(p));
      if (marks.has(pos)) marks.delete(pos);
      else marks.add(pos);
      tk.st.marks[key] = Array.from(marks);
      tkSave();
      const after = lineInfo(n, (p) => marks.has(p));
      if (after.count > before.count || (after.full && !before.full)) {
        sfx.win();
        buzz([80, 40, 160]);
        confetti(after.full ? 160 : 70);
      } else {
        sfx.mark();
        buzz(20);
      }
      render();
    },
    tkReset: () => {
      delete tk.st.marks[tkKey()];
      tkSave();
      render();
    },
  };

  const inputs = {
    winName: (el) => { ui.winName = el.value; },
    seek: (el) => { pl.seeking = true; seekTo(Number(el.value)); },
  };

  const changes = {
    seek: () => { pl.seeking = false; },
    checkOther: (el) => {
      const no = Math.floor(Number(el.value));
      if (!(no >= 1 && no <= MAX_NO)) return;
      ui.checkNo = no;
      ui.winName = '';
      render();
    },
    files: async (el) => {
      await addFiles(el.files);
      el.value = '';
      render();
    },
  };

  app.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (!el || el.disabled) return;
    const fn = actions[el.dataset.act];
    if (fn) fn(el, e);
  });
  app.addEventListener('input', (e) => {
    const fn = inputs[e.target.dataset.in];
    if (fn) fn(e.target);
  });
  app.addEventListener('change', (e) => {
    const fn = changes[e.target.dataset.ch];
    if (fn) fn(e.target);
  });
  app.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.id === 'tk-no') actions.tkOpen();
    else if (e.key === 'Enter' && e.target.matches('input[type="text"]')) e.target.blur();
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.file-btn')) {
      e.preventDefault();
      e.target.querySelector('input').click();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && ui.qrBig) {
      ui.qrBig = false;
      render();
      return;
    }
    if (e.code !== 'Space' || e.repeat) return;
    if (e.target.closest && e.target.closest('input, textarea, select, button, summary, label, a')) return;
    if (!document.getElementById('pl-play')) return;
    e.preventDefault();
    togglePlay();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (ui.screen === 'ticket' || (ui.screen === 'game' && game && game.phase !== 'over')) wakeOn();
  });
  window.addEventListener('hashchange', () => {
    openTicket().then((isTicket) => {
      if (!isTicket && ui.screen === 'ticket') go('home');
    });
  });

  openTicket().then((isTicket) => {
    if (!isTicket) render();
    loadTracks();
  });
})();

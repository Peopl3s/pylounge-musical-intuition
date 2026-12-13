/* «Музыкальная интуиция» — угадай, кто поёт. Один экран на всю компанию. */
(() => {
  'use strict';

  // ---------- хранилище ----------
  const LS_GAME = 'intuition:game:v1';
  const LS_PREFS = 'intuition:prefs:v1';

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
  const MIN_P = 3;
  const MAX_P = 8;
  const JACKPOT = 1000000;
  const STEP = 100000;
  const LOOK_TIME = 30;
  const ROLL_MS = 2300;
  const RING = 2 * Math.PI * 54;
  const AUDIO_RE = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|webm)$/i;
  const AVATARS = ['🎤', '🎸', '🎹', '🎷', '🥁', '🎺', '🎻', '🪗'];
  const FRAG_STARTS = [0, 30, 60, 90];
  const ROLE = { singer: 'певец', fake: 'самозванец' };

  const ROUNDS = {
    look: {
      name: 'Первое впечатление', icon: '👀',
      text: 'Исполнители выходят и молча позируют. Ни слова, ни звука — судим только по образу.',
    },
    lip: {
      name: 'Фонограмма', icon: '🎧',
      text: 'Каждый «поёт» под фонограмму. Следите за дыханием, артикуляцией и тем, знает ли человек слова.',
    },
    clue: {
      name: 'Улики', icon: '🔎',
      text: 'У каждого есть факт из музыкального прошлого. У певцов он настоящий, у самозванцев — выдуманный.',
    },
    talk: {
      name: 'Допрос', icon: '🕵️',
      text: 'Вопрос каждому и время на ответ. Певцы говорят правду, самозванцы выкручиваются.',
    },
  };
  // сколько исполнителей выбывает → какие раунды играем и скольких убираем в каждом
  const PLANS = {
    2: [['lip', 1], ['talk', 1]],
    3: [['look', 1], ['lip', 1], ['talk', 1]],
    4: [['look', 1], ['lip', 1], ['clue', 1], ['talk', 1]],
    5: [['look', 1], ['lip', 2], ['clue', 1], ['talk', 1]],
    6: [['look', 1], ['lip', 2], ['clue', 2], ['talk', 1]],
    7: [['look', 2], ['lip', 2], ['clue', 2], ['talk', 1]],
  };
  const DARK_PHASES = ['secret', 'secretBad', 'ready', 'intro', 'truth', 'offer', 'final'];

  // ---------- состояние ----------
  const prefs = Object.assign(
    { guesser: '', names: ['', '', '', '', ''], sound: true, fragment: 30, fragStart: 30, talkTime: 30, hall: [] },
    load(LS_PREFS, {}),
  );
  if (!Array.isArray(prefs.names) || prefs.names.length < MIN_P || prefs.names.length > MAX_P) {
    prefs.names = ['', '', '', '', ''];
  }
  prefs.names = prefs.names.map((s) => String(s || ''));
  prefs.guesser = String(prefs.guesser || '');
  if (![20, 30, 45].includes(prefs.fragment)) prefs.fragment = 30;
  if (!FRAG_STARTS.includes(prefs.fragStart)) prefs.fragStart = 30;
  if (![20, 30, 45, 60].includes(prefs.talkTime)) prefs.talkTime = 30;
  if (!Array.isArray(prefs.hall)) prefs.hall = [];

  let game = load(LS_GAME, null);
  if (game && (!Array.isArray(game.performers) || !Array.isArray(game.plan) || !game.phase)) game = null;

  let tracks = [];
  let tracksState = 'loading'; // loading | ok

  const ui = { screen: 'home', modal: null, err: '', rolling: false, idea: -1 };
  const run = { raf: 0, deadline: 0, total: 0, lastSec: -1, roll: 0, wake: null };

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
  const nTracks = (n) => `${n} ${plural(n, 'трек', 'трека', 'треков')}`;
  const money = (n) => `${Number(n).toLocaleString('ru-RU')}&nbsp;₽`;
  const rnd = (n) => Math.floor(Math.random() * n);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function fmtTime(sec) {
    if (!isFinite(sec) || sec < 0) return '–:––';
    const s = Math.floor(sec);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  const byId = (id) => game.performers[id];
  const alive = () => game.performers.filter((p) => !p.out);
  const curRound = () => game.plan[game.r];
  const hasClueRound = () => game.plan.some((r) => r.type === 'clue');
  const finalist = () => alive()[0] || game.performers[game.performers.length - 1];

  // ---------- звук, вибрация, экран ----------
  let actx = null;
  function audioCtx() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    actx = actx || new AC();
    if (actx.state === 'suspended') actx.resume();
    return actx;
  }
  function tone(freq, dur, opts) {
    if (!prefs.sound) return;
    const o = Object.assign({ type: 'sine', vol: 0.2, at: 0 }, opts);
    try {
      const ctx = audioCtx();
      if (!ctx) return;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const t = ctx.currentTime + o.at;
      osc.type = o.type;
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(o.vol, t + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + dur + 0.03);
    } catch (e) { /* звук не обязателен */ }
  }
  const sfx = {
    tap: () => tone(520, 0.05, { type: 'triangle', vol: 0.08 }),
    cd: () => tone(523, 0.14),
    tick: () => tone(988, 0.07, { type: 'square', vol: 0.08 }),
    time: () => [880, 880, 880].forEach((f, i) => tone(f, 0.16, { at: i * 0.2, type: 'square', vol: 0.1 })),
    roll: () => {
      const n = Math.floor((ROLL_MS - 200) / 62);
      for (let i = 0; i < n; i++) {
        tone(i % 2 ? 146 : 130, 0.055, { type: 'triangle', vol: 0.06 + (i / n) * 0.2, at: i * 0.062 });
      }
    },
    win: () => [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.22, { at: i * 0.11, type: 'triangle' })),
    lose: () => {
      tone(233, 0.35, { type: 'sawtooth', vol: 0.12 });
      tone(174, 0.6, { type: 'sawtooth', vol: 0.12, at: 0.28 });
    },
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
  const DB_NAME = 'intuition';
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
    if (!typing) render();
  }

  // Возвращает id выбранных файлов — и новых, и уже лежавших в плейлисте.
  async function addFiles(list) {
    const ids = [];
    for (const f of Array.from(list || [])) {
      if (!(f.type || '').startsWith('audio/') && !AUDIO_RE.test(f.name)) continue;
      const name = f.name.normalize('NFC');
      ids.push(name);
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
    return ids;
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
  audio.preload = 'metadata';
  const pl = {
    key: null, mode: null, startAt: 0, fragEnd: 0, raf: 0,
    karaoke: false, graph: null, failed: false, autoplay: false, seeking: false,
  };
  const KARAOKE_OK = location.protocol !== 'file:' && !!(window.AudioContext || window.webkitAudioContext);

  // Приглушение голоса: вычитаем правый канал из левого — всё, что сведено по центру
  // (обычно это вокал), гасится. Бас возвращаем отдельно, иначе пропадёт и он.
  function karaokeGraph() {
    if (pl.graph) return pl.graph;
    if (!KARAOKE_OK) return null;
    try {
      const ctx = audioCtx();
      const src = ctx.createMediaElementSource(audio);
      const dry = ctx.createGain();
      const wet = ctx.createGain();
      wet.gain.value = 0;
      src.connect(dry).connect(ctx.destination);

      const split = ctx.createChannelSplitter(2);
      src.connect(split);
      const side = ctx.createGain();
      side.gain.value = 0.5;
      const inv = ctx.createGain();
      inv.gain.value = -1;
      split.connect(side, 0);
      split.connect(inv, 1);
      inv.connect(side);
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 170;
      side.connect(hp).connect(wet);

      const mono = ctx.createGain();
      mono.gain.value = 0.5;
      split.connect(mono, 0);
      split.connect(mono, 1);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 170;
      mono.connect(lp).connect(wet);

      // разность каналов бывает громче исходника — лимитер не даёт ей хрипеть
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -4;
      limiter.knee.value = 4;
      limiter.ratio.value = 16;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.15;
      wet.connect(limiter).connect(ctx.destination);
      pl.graph = { ctx, dry, wet };
    } catch (e) {
      pl.graph = null;
    }
    return pl.graph;
  }
  function applyKaraoke() {
    const on = pl.karaoke && pl.mode === 'full';
    if (!on && !pl.graph) return;
    const g = karaokeGraph();
    if (!g) return;
    g.dry.gain.value = on ? 0 : 1;
    g.wet.gain.value = on ? 1.5 : 0;
  }

  function stopAudio() {
    cancelAnimationFrame(pl.raf);
    pl.raf = 0;
    pl.fragEnd = 0;
    pl.autoplay = false;
    pl.seeking = false;
    if (!audio.paused) audio.pause();
    audio.volume = 1;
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
    applyKaraoke();
  }
  function mountPlayer() {
    const el = app.querySelector('[data-player]');
    if (!el) {
      if (ui.screen === 'playlist' && pl.key && pl.key.startsWith('preview:')) return;
      if (pl.key) {
        stopAudio();
        pl.key = null;
      }
      return;
    }
    const track = trackBy(el.dataset.file);
    if (!track) return;
    if (pl.key !== el.dataset.key) loadTrack(el.dataset.key, track, el.dataset.mode);
    syncPlayer();
  }
  function fragCheck() {
    if (pl.mode !== 'frag' || !pl.fragEnd || audio.paused) return;
    const left = pl.fragEnd - audio.currentTime;
    if (left <= 0) {
      pl.fragEnd = 0;
      audio.pause();
      audio.volume = 1;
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
      if (pl.failed) info.textContent = 'не удалось загрузить трек';
      else if (pl.mode === 'frag') {
        info.textContent = playing && pl.fragEnd
          ? `осталось ${Math.max(0, Math.ceil(pl.fragEnd - audio.currentTime))} с`
          : `фрагмент ${prefs.fragment} с`;
      } else info.textContent = '';
    }
  }
  function playerTick() {
    fragCheck();
    syncPlayer();
    pl.raf = audio.paused ? 0 : requestAnimationFrame(playerTick);
  }
  function startPlay() {
    if (pl.graph && pl.graph.ctx.state === 'suspended') pl.graph.ctx.resume();
    audio.volume = 1;
    if (pl.mode === 'frag') pl.fragEnd = audio.currentTime + prefs.fragment;
    audio.play().catch(() => {});
  }
  function togglePlay() {
    if (!pl.key || pl.failed) return;
    if (audio.readyState < 1) {
      pl.autoplay = !pl.autoplay; // нажали раньше, чем трек загрузился, — стартуем сами
      const btn = document.getElementById('pl-play');
      if (btn) btn.classList.toggle('on', pl.autoplay);
      return;
    }
    if (audio.paused) {
      startPlay();
    } else {
      audio.pause();
      pl.fragEnd = 0;
      audio.volume = 1;
    }
  }
  function seekTo(sec) {
    const dur = isFinite(audio.duration) ? audio.duration : 0;
    const t = dur ? clamp(sec, 0, Math.max(0, dur - 0.25)) : Math.max(0, sec);
    try { audio.currentTime = t; } catch (e) { /* ещё не загрузился */ }
    if (pl.mode === 'frag' && pl.fragEnd) pl.fragEnd = t + prefs.fragment;
    syncPlayer();
  }

  audio.addEventListener('loadedmetadata', () => {
    if (pl.startAt) {
      const max = Math.max(0, audio.duration - prefs.fragment - 1);
      try { audio.currentTime = Math.min(pl.startAt, max); } catch (e) { /* noop */ }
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
    if (ui.screen === 'playlist') render();
  });
  audio.addEventListener('pause', () => {
    syncPlayer();
    if (ui.screen === 'playlist') render();
  });
  audio.addEventListener('ended', () => {
    pl.fragEnd = 0;
    audio.volume = 1;
    syncPlayer();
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

  // ---------- таймер ----------
  function stopTimer() {
    cancelAnimationFrame(run.raf);
    run.raf = 0;
    run.deadline = 0;
  }
  function timerLoop() {
    const num = document.getElementById('tm-num');
    const prog = document.getElementById('tm-prog');
    const box = document.getElementById('tm');
    if (!num || !prog || !box) {
      stopTimer();
      return;
    }
    const left = run.deadline - performance.now();
    const sec = Math.max(0, Math.ceil(left / 1000));
    if (sec !== run.lastSec) {
      run.lastSec = sec;
      if (sec <= 5 && sec > 0) sfx.tick();
    }
    num.textContent = String(sec);
    prog.style.strokeDashoffset = String(RING * (1 - Math.max(0, left) / run.total));
    box.classList.toggle('hot', sec <= 5);
    if (left <= 0) {
      run.raf = 0;
      run.deadline = 0;
      sfx.time();
      buzz([200, 80, 200]);
      const btn = document.getElementById('tm-btn');
      if (btn) btn.textContent = '▶ Запустить снова';
      return;
    }
    run.raf = requestAnimationFrame(timerLoop);
  }
  function stopRun() {
    stopTimer();
    clearTimeout(run.roll);
    run.roll = 0;
    ui.rolling = false;
  }

  // ---------- логика игры ----------
  function newQuestion(exceptIdx) {
    const used = new Set(Object.values(game.q));
    used.add(exceptIdx);
    const free = QUESTIONS.map((_, i) => i).filter((i) => !used.has(i));
    return free.length ? free[rnd(free.length)] : rnd(QUESTIONS.length);
  }

  function startGame() {
    const names = prefs.names.map((s, i) => s.trim().slice(0, 24) || `Исполнитель ${i + 1}`);
    game = {
      guesser: prefs.guesser.trim().slice(0, 24) || 'Игрок',
      performers: names.map((name, id) => ({
        id, name, role: null, track: null, clue: '', out: false, outRound: null,
      })),
      plan: PLANS[names.length - 1].map(([type, kills]) => ({ type, kills })),
      r: 0,
      phase: 'secret',
      si: 0,
      sstep: 'pass',
      cur: 0,
      picked: [],
      ti: 0,
      shown: false,
      flipped: [],
      q: {},
      pose: rnd(POSES.length),
      bank: 0,
      risk: null,
      over: false,
    };
    game.performers.forEach((p) => { game.q[p.id] = newQuestion(-1); });
    ui.err = '';
    ui.idea = -1;
  }

  function enterRound() {
    game.phase = 'intro';
    game.cur = 0;
    game.picked = [];
    game.flipped = [];
  }

  function afterTruth() {
    game.ti += 1;
    game.shown = false;
    if (game.ti < game.picked.length) return;
    game.r += 1;
    if (game.r < game.plan.length) {
      enterRound();
      return;
    }
    if (game.bank > 0) game.phase = 'offer';
    else {
      game.risk = true;
      game.phase = 'final';
    }
  }

  function outcome() {
    const f = finalist();
    const singer = f.role === 'singer';
    if (game.risk) {
      return singer
        ? { good: true, win: JACKPOT, thief: 0 }
        : { good: false, win: 0, thief: JACKPOT };
    }
    return { good: !singer, win: game.bank, thief: 0 };
  }

  function commitReveal() {
    if (game.phase === 'truth') {
      const p = byId(game.picked[game.ti]);
      p.out = true;
      p.outRound = game.r;
      game.shown = true;
      if (p.role === 'fake') {
        game.bank += STEP;
        sfx.win();
        confetti(70);
        buzz(60);
      } else {
        sfx.lose();
        buzz([120, 60, 120]);
      }
    } else if (game.phase === 'final') {
      game.phase = 'over';
      game.over = true;
      const o = outcome();
      const f = finalist();
      prefs.hall.unshift({ g: game.guesser, f: f.name, role: f.role, win: o.win, thief: o.thief });
      prefs.hall = prefs.hall.slice(0, 12);
      if (o.good) {
        sfx.win();
        confetti(o.win >= JACKPOT ? 220 : 120);
      } else {
        sfx.lose();
      }
      wakeOff();
    }
    persist();
    render();
    window.scrollTo(0, 0);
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
  function gameBar(withBank) {
    return topbar(`
      ${withBank ? `<span class="round-tag">Банк ${money(game.bank)}</span>` : ''}
      ${soundBtn()}
      <button class="icon-btn" data-act="menu" aria-label="Меню" title="Меню">☰</button>`);
  }

  function chips(key, options, current) {
    return `<div class="chips">${options.map((o) => `
      <button class="chip${o.value === current ? ' on' : ''}" data-act="set" data-key="${key}" data-val="${o.value}" aria-pressed="${o.value === current}">${o.label}</button>`).join('')}</div>`;
  }

  function pcard(p, opts) {
    const o = opts || {};
    const tag = o.act ? 'button' : 'div';
    const cls = ['pcard', `c${p.id % 3}`, o.sel ? 'sel' : '', o.big ? 'big' : ''].filter(Boolean).join(' ');
    const attrs = o.act ? ` data-act="${o.act}" data-id="${p.id}" aria-pressed="${o.sel ? 'true' : 'false'}"` : '';
    return `
      <${tag} class="${cls}"${attrs}>
        <span class="pnum">${p.id + 1}</span>
        <span class="pava" aria-hidden="true">${AVATARS[p.id % AVATARS.length]}</span>
        <span class="pcard-name">${esc(p.name)}</span>
        ${o.extra || ''}
      </${tag}>`;
  }

  function outStrip() {
    const outs = game.performers.filter((p) => p.out);
    if (!outs.length) return '';
    return `
      <section class="outs">
        <h3 class="h3 muted">Уже выбыли</h3>
        <ul class="plist">${outs.map((p) => `
          <li class="${p.role}"><span class="pname">${p.role === 'singer' ? '🎤' : '🎭'} ${esc(p.name)}</span><span class="tag">${ROLE[p.role]}</span></li>`).join('')}
        </ul>
      </section>`;
  }

  function roundBadge() {
    const r = curRound();
    return `<div class="badge">Раунд ${game.r + 1} из ${game.plan.length} · ${ROUNDS[r.type].name}</div>`;
  }

  function timerHtml(sec) {
    const running = run.deadline > 0;
    return `
      <div class="timer-box" data-sec="${sec}">
        <div class="timer" id="tm">
          <svg viewBox="0 0 120 120" aria-hidden="true">
            <circle class="track" cx="60" cy="60" r="54"/>
            <circle class="prog" id="tm-prog" cx="60" cy="60" r="54" stroke-dasharray="${RING}" stroke-dashoffset="0"/>
          </svg>
          <div class="timer-num" id="tm-num">${sec}</div>
        </div>
        <button class="btn small" data-act="timer" id="tm-btn">${running ? '↺ Сбросить' : '▶ Запустить таймер'}</button>
      </div>`;
  }

  function addBtn(label, cls, pid) {
    return `
      <label class="btn ${cls || ''} file-btn" tabindex="0" role="button">
        ${label}
        <input type="file" accept="audio/*,.mp3,.m4a,.ogg,.wav,.flac" multiple data-ch="files"${pid == null ? '' : ` data-id="${pid}"`} hidden>
      </label>`;
  }

  function trackSelect(p) {
    return `
      <select class="select" data-ch="track" data-id="${p.id}" aria-label="Песня">
        <option value="">Без трека — а капелла</option>
        ${tracks.map((t) => `<option value="${esc(t.id)}"${t.id === p.track ? ' selected' : ''}>${esc(trackLabel(t))}</option>`).join('')}
      </select>`;
  }

  function playerHtml(mode, p) {
    const t = trackBy(p.track);
    if (!t) {
      const none = p.track
        ? 'Трек не найден в плейлисте.'
        : (mode === 'frag' ? 'Песня не выбрана — выберите трек для фонограммы.' : 'Песня не выбрана — поём а капелла.');
      return `
        <section class="player empty">
          <p class="pl-none">${none}</p>
          ${tracks.length ? trackSelect(p) : ''}
          ${addBtn('＋ Загрузить песню с устройства', 'small', p.id)}
        </section>`;
    }
    const extra = mode === 'frag'
      ? `<div class="pl-row">
           <span class="pl-label">Старт фрагмента</span>
           <div class="chips">${FRAG_STARTS.map((s) => `
             <button class="chip${prefs.fragStart === s ? ' on' : ''}" data-act="fragStart" data-val="${s}">${fmtTime(s)}</button>`).join('')}</div>
         </div>`
      : (KARAOKE_OK ? `
         <div class="pl-row">
           <button class="chip${pl.karaoke ? ' on' : ''}" data-act="karaoke" aria-pressed="${pl.karaoke}">🎙 Караоке: приглушить голос</button>
           <span class="pl-hint">работает на стереозаписях, результат зависит от сведения</span>
         </div>` : '');
    return `
      <section class="player" data-player data-key="${mode}:${p.id}:${esc(t.id)}" data-file="${esc(t.id)}" data-mode="${mode}">
        <div class="pl-title"><b>${esc(t.title)}</b>${t.artist ? `<span>${esc(t.artist)}</span>` : ''}</div>
        <input type="range" class="seek" id="pl-seek" data-in="seek" data-ch="seek" min="0" max="100" step="0.1" value="0" aria-label="Перемотка">
        <div class="pl-times"><span id="pl-cur">0:00</span><span id="pl-info"></span><span id="pl-dur">–:––</span></div>
        <div class="pl-ctrl">
          <button class="round-btn" data-act="seekBy" data-d="-10" aria-label="Назад на 10 секунд">−10</button>
          <button class="play-btn" data-act="playToggle" id="pl-play" aria-label="Играть">▶</button>
          <button class="round-btn" data-act="seekBy" data-d="10" aria-label="Вперёд на 10 секунд">+10</button>
        </div>
        ${extra}
        <details class="pl-more"><summary>Сменить песню</summary>
          <div class="stack">${trackSelect(p)}${addBtn('＋ Загрузить песню с устройства', 'small', p.id)}</div>
        </details>
      </section>`;
  }

  function stamp(role) {
    return `<div class="stamp ${role}">${role === 'singer' ? '🎤 Певец' : '🎭 Самозванец'}</div>`;
  }

  // ---------- разметка: меню ----------
  function hallHtml() {
    if (!prefs.hall.length) return '';
    return `
      <section class="group">
        <div class="hall-head"><h3 class="h3">Итоги вечера</h3><button class="swap" data-act="clearHall">очистить</button></div>
        <ul class="hall">${prefs.hall.slice(0, 6).map((h) => `
          <li>${h.thief
            ? `<span>🎭 <b>${esc(h.f)}</b> обводит вокруг пальца: ${esc(h.g)}</span><b>${money(h.thief)}</b>`
            : `<span>${h.win ? '🏆' : '🙈'} <b>${esc(h.g)}</b> · финалист ${esc(h.f)} — ${ROLE[h.role] || ''}</span><b>${money(h.win)}</b>`}
          </li>`).join('')}
        </ul>
      </section>`;
  }

  function tracksFoot() {
    if (tracksState === 'loading') return 'Загружаем плейлист…';
    if (!tracks.length) return 'Плейлист пуст — добавьте песни с устройства';
    return `В плейлисте ${nTracks(tracks.length)}`;
  }

  function viewHome() {
    const canResume = game && !game.over;
    return `
      ${topbar(soundBtn())}
      <main class="wrap screen home">
        <div class="hero">
          <img class="hero-logo" src="img/logo.png" alt="PyLounge" width="132" height="132">
          <div class="badge">шоу для компании</div>
          <h1 class="title">Музыкальная интуиция</h1>
          <p class="lead">Кто из друзей правда поёт, а кто только открывает рот? Угадайте, не услышав ни ноты, — и заберите миллион.</p>
        </div>
        <div class="stack">
          ${canResume ? '<button class="btn primary" data-act="resume">Продолжить игру</button>' : ''}
          <button class="btn ${canResume ? 'secondary' : 'primary'}" data-act="new">Новая игра</button>
          <div class="row">
            <button class="btn" data-act="rules">Правила</button>
            <button class="btn" data-act="playlist">Плейлист</button>
          </div>
        </div>
        ${hallHtml()}
        <p class="foot">Один ноутбук или телефон на всю компанию · от 4 человек · ${tracksFoot()}</p>
      </main>`;
  }

  function viewRules() {
    return `
      ${topbar(soundBtn())}
      <main class="wrap screen">
        <h2 class="h">Правила</h2>
        <p class="lead-sm">Один игрок угадывает, остальные — <b>тайные исполнители</b>. Часть из них правда умеет петь, часть — самозванцы. Услышать голос можно только тогда, когда исполнитель уже выбыл.</p>
        <ol class="rules">
          <li><b>Тайные анкеты.</b> Каждый исполнитель по секрету отмечает, певец он или самозванец, выбирает песню и оставляет улику о себе. Угадывающий в это время не смотрит на экран.</li>
          <li><b>Первое впечатление.</b> Исполнители молча позируют. Судим только по образу.</li>
          <li><b>Фонограмма.</b> Каждый «поёт» под фрагмент своей песни. Смотрите на дыхание, артикуляцию и знание слов.</li>
          <li><b>Улики.</b> Факты из музыкального прошлого: у певцов настоящие, у самозванцев — выдуманные.</li>
          <li><b>Допрос.</b> Вопрос каждому и время на ответ. Певцы говорят правду, самозванцы выкручиваются.</li>
          <li><b>Момент истины.</b> После каждого раунда игрок убирает одного или двоих. Выбывший поёт вживую — и все узнают правду. За каждого самозванца в банк падает ${money(STEP)}.</li>
          <li><b>Финал.</b> Остаётся один. Игрок может забрать банк или рискнуть: если финалист поёт — выигрыш ${money(JACKPOT)}, если это самозванец — миллион достаётся ему.</li>
        </ol>
        <section class="card">
          <h3 class="h3">Советы ведущему</h3>
          <p>Заранее добавьте песни в «Плейлист» — они берутся с этого устройства. Выведите игру на телевизор или колонку — фонограмма должна звучать громко. Исполнителям до своего выхода нельзя петь, напевать и подсказывать. Зал может советовать, но решение всегда за игроком.</p>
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
        <h2 class="h">Плейлист</h2>
        <p class="lead-sm">Под эти песни исполнители открывают рот в «Фонограмме» и поют вживую в «Моменте истины». Файлы берутся с этого устройства и остаются в браузере — в интернет они не уходят.</p>
        ${tracks.length ? `
          <ul class="tracks">${tracks.map((t) => {
            const on = playingKey === `preview:${t.id}`;
            return `
              <li>
                <button class="round-btn${on ? ' on' : ''}" data-act="preview" data-file="${esc(t.id)}" aria-label="${on ? 'Пауза' : 'Слушать'}">${on ? '❚❚' : '▶'}</button>
                <div class="tr-text"><b>${esc(t.title)}</b><span>${esc(t.artist || 'без исполнителя')}${t.saved ? '' : ' · до перезагрузки'}</span></div>
                <button class="icon-btn dark" data-act="delTrack" data-file="${esc(t.id)}" aria-label="Убрать «${esc(t.title)}» из плейлиста">✕</button>
              </li>`;
          }).join('')}</ul>` : `<p class="empty-note">${tracksState === 'loading' ? 'Загружаем…' : 'Пока пусто. Добавьте mp3 с этого устройства — без них «Фонограмма» останется без музыки.'}</p>`}
        ${addBtn('＋ Добавить песни с устройства', 'secondary')}
        ${unsaved ? '<p class="err">Браузер не дал сохранить часть песен (так бывает в приватном режиме) — они пропадут после перезагрузки страницы.</p>' : ''}
        <p class="hint">Назовите файл «Исполнитель - Название.mp3» — из имени игра берёт подписи. Песни сохраняются в этом браузере и переживают перезагрузку; на другом устройстве их нужно добавить заново.</p>
        <button class="btn" data-act="home">В меню</button>
      </main>`;
  }

  function planText(n) {
    const plan = PLANS[n - 1];
    return plan.map(([type, kills]) => `${ROUNDS[type].icon} ${ROUNDS[type].name} <small>−${kills}</small>`).join(' → ');
  }

  function viewSetup() {
    const n = prefs.names.length;
    return `
      ${topbar(soundBtn())}
      <main class="wrap screen setup">
        <h2 class="h">Новая игра</h2>

        <section class="group">
          <h3 class="h3">Кто угадывает</h3>
          <input type="text" data-in="guesser" maxlength="24" placeholder="Игрок или команда" value="${esc(prefs.guesser)}" autocomplete="off" enterkeyhint="done">
        </section>

        <section class="group">
          <h3 class="h3">Тайные исполнители <span class="muted">${n} из ${MAX_P}</span></h3>
          <div class="names">${prefs.names.map((name, i) => `
            <div class="name-row">
              <span class="num">${i + 1}</span>
              <input type="text" data-in="name" data-i="${i}" maxlength="24" placeholder="Исполнитель ${i + 1}" value="${esc(name)}" autocomplete="off" enterkeyhint="done">
              <button class="icon-btn dark" data-act="removeP" data-i="${i}" aria-label="Убрать исполнителя ${i + 1}" ${n <= MIN_P ? 'disabled' : ''}>✕</button>
            </div>`).join('')}
          </div>
          <button class="btn small" data-act="addP" ${n >= MAX_P ? 'disabled' : ''}>＋ Добавить исполнителя</button>
          <p class="hint">Среди них должны быть и те, кто умеет петь, и те, кто нет. Кто есть кто — каждый отметит сам в тайной анкете.</p>
        </section>

        <section class="group">
          <h3 class="h3">Песни <span class="muted">${tracksState === 'loading' ? '…' : (tracks.length ? nTracks(tracks.length) : 'пока нет')}</span></h3>
          ${addBtn('＋ Добавить песни с устройства', 'small')}
          <p class="hint">Под них исполнители «поют» в «Фонограмме» и вживую в «Моменте истины». Файлы остаются в этом браузере.</p>
        </section>

        <section class="group">
          <h3 class="h3">План шоу</h3>
          <p class="plan">${planText(n)} → 🏁 Финал</p>
        </section>

        <section class="group">
          <h3 class="h3">Фрагмент фонограммы</h3>
          ${chips('fragment', [20, 30, 45].map((v) => ({ value: v, label: `${v} с` })), prefs.fragment)}
        </section>

        <section class="group">
          <h3 class="h3">Время на ответ в допросе</h3>
          ${chips('talkTime', [20, 30, 45, 60].map((v) => ({ value: v, label: `${v} с` })), prefs.talkTime)}
        </section>

        <div class="sticky-cta">
          ${tracksState === 'ok' && !tracks.length ? '<div class="deck">Без песен играть можно, но «Фонограмма» останется без музыки</div>' : ''}
          <button class="btn primary" data-act="start">Дальше — тайные анкеты →</button>
        </div>
      </main>`;
  }

  // ---------- разметка: игра ----------
  function viewSecret() {
    const p = byId(game.si);
    const n = game.performers.length;
    if (game.sstep === 'pass') {
      return `
        ${gameBar(false)}
        <main class="wrap screen center-col">
          <div class="badge">Тайная анкета ${game.si + 1} из ${n}</div>
          <p class="lead-sm center">Устройство берёт</p>
          <h2 class="who">${esc(p.name)}</h2>
          <p class="center soft">Отойдите так, чтобы экран не видел никто — особенно ${esc(game.guesser)}.</p>
          <button class="btn primary xl" data-act="secretOpen">Никто не смотрит</button>
        </main>`;
    }
    const idea = ui.idea >= 0 ? CLUE_IDEAS[ui.idea] : '';
    return `
      ${gameBar(false)}
      <main class="wrap screen">
        <div class="badge">Тайная анкета ${game.si + 1} из ${n}</div>
        <h2 class="h center">${esc(p.name)}, кто вы сегодня?</h2>
        <div class="roles">
          <button class="role${p.role === 'singer' ? ' on' : ''}" data-act="role" data-val="singer" aria-pressed="${p.role === 'singer'}">
            <span class="role-ico">🎤</span><b>Я пою</b><small>умею петь и докажу это вживую</small>
          </button>
          <button class="role${p.role === 'fake' ? ' on' : ''}" data-act="role" data-val="fake" aria-pressed="${p.role === 'fake'}">
            <span class="role-ico">🎭</span><b>Я самозванец</b><small>петь не умею, но сыграю так, будто умею</small>
          </button>
        </div>

        <section class="group">
          <h3 class="h3">Ваша песня</h3>
          ${trackSelect(p)}
          ${addBtn('＋ Загрузить свою с устройства', 'small', p.id)}
          <p class="hint">Под неё вы откроете рот в «Фонограмме» и споёте вживую, когда придёт момент истины.</p>
        </section>

        ${hasClueRound() ? `
        <section class="group">
          <h3 class="h3">Улика о вас</h3>
          <textarea data-in="clue" maxlength="140" rows="3" placeholder="Факт из вашего музыкального прошлого">${esc(p.clue)}</textarea>
          <p class="hint">Певец пишет правду, самозванец — убедительную выдумку. Улику увидят все.</p>
          <button class="swap" data-act="idea">🎲 Подсказать идею</button>
          ${idea ? `<p class="idea">Например: «${esc(idea)}»</p>` : ''}
        </section>` : ''}

        ${ui.err ? `<p class="err">${esc(ui.err)}</p>` : ''}
        <button class="btn primary" data-act="secretDone">Готово — спрятать анкету</button>
      </main>`;
  }

  function viewSecretBad() {
    return `
      ${gameBar(false)}
      <main class="wrap screen center-col">
        <div class="badge">Стоп</div>
        <h2 class="h center">Так шоу не получится</h2>
        <p class="center soft">Среди исполнителей должны быть и певцы, и самозванцы — хотя бы по одному. Договоритесь без свидетелей и заполните анкеты заново.</p>
        <button class="btn primary" data-act="secretRedo">Заполнить заново</button>
      </main>`;
  }

  function viewReady() {
    return `
      ${gameBar(true)}
      <main class="wrap screen center-col">
        <div class="badge">Анкеты спрятаны</div>
        <h2 class="who">Зовите игрока</h2>
        <p class="center soft"><b>${esc(game.guesser)}</b> угадывает, кто из исполнителей правда поёт. За каждого найденного самозванца — ${money(STEP)} в банк, главный приз — ${money(JACKPOT)}.</p>
        <div class="pgrid">${game.performers.map((p) => pcard(p)).join('')}</div>
        <button class="btn primary xl" data-act="showStart">Начать шоу</button>
      </main>`;
  }

  function viewIntro() {
    const r = curRound();
    const info = ROUNDS[r.type];
    return `
      ${gameBar(true)}
      <main class="wrap screen center-col">
        <div class="badge">Раунд ${game.r + 1} из ${game.plan.length}</div>
        <div class="intro-ico" aria-hidden="true">${info.icon}</div>
        <h2 class="title sm">${info.name}</h2>
        <p class="lead center">${info.text}</p>
        <p class="center soft">В конце раунда ${r.kills === 1 ? 'выбывает <b>один</b> исполнитель' : `выбывают <b>${r.kills}</b> исполнителя`}.</p>
        <button class="btn primary xl" data-act="roundStart">Поехали</button>
      </main>`;
  }

  function seqNav(n) {
    const last = game.cur >= n - 1;
    return `
      <div class="row">
        <button class="btn" data-act="prev" ${game.cur === 0 ? 'disabled' : ''}>← Назад</button>
        ${last
          ? '<button class="btn primary" data-act="toPick">К выбору →</button>'
          : '<button class="btn primary" data-act="next">Следующий →</button>'}
      </div>`;
  }

  function viewRound() {
    const r = curRound();
    const list = alive();
    const toPick = '<div class="sticky-cta"><button class="btn primary" data-act="toPick">К выбору: кто выбывает →</button></div>';

    if (r.type === 'look') {
      return `
        ${gameBar(true)}
        <main class="wrap wide screen setup">
          ${roundBadge()}
          <p class="lead-sm center">Исполнители выходят и молча позируют. Говорить и петь нельзя.</p>
          <section class="task">
            <div class="task-cat">Задание на образ</div>
            <div class="task-text">${esc(POSES[game.pose])}</div>
            <button class="swap" data-act="newPose">↻ Другое задание</button>
          </section>
          <div class="pgrid">${list.map((p) => pcard(p)).join('')}</div>
          ${timerHtml(LOOK_TIME)}
          ${outStrip()}
          ${toPick}
        </main>`;
    }

    if (r.type === 'clue') {
      const allOpen = list.every((p) => game.flipped.includes(p.id));
      return `
        ${gameBar(true)}
        <main class="wrap wide screen setup">
          ${roundBadge()}
          <p class="lead-sm center">Открывайте улики по одной. У певцов они настоящие, у самозванцев — выдуманные.</p>
          <div class="pgrid clues">${list.map((p) => {
            const open = game.flipped.includes(p.id);
            return pcard(p, {
              act: open ? '' : 'flip',
              extra: open
                ? `<span class="clue-text">${esc(p.clue || 'Улики нет. Подозрительно!')}</span>`
                : '<span class="clue-closed">🔎 Открыть улику</span>',
            });
          }).join('')}</div>
          ${allOpen ? '' : '<button class="btn small" data-act="flipAll">Открыть все улики</button>'}
          ${outStrip()}
          ${toPick}
        </main>`;
    }

    game.cur = clamp(game.cur, 0, list.length - 1);
    const p = list[game.cur];
    const step = `<p class="step">Исполнитель ${game.cur + 1} из ${list.length}</p>`;

    if (r.type === 'lip') {
      return `
        ${gameBar(true)}
        <main class="wrap screen">
          ${roundBadge()}
          ${step}
          ${pcard(p, { big: true })}
          <p class="lead-sm center">${esc(p.name)} «поёт» под фонограмму. Микрофон в руку — и ни звука своим голосом.</p>
          ${playerHtml('frag', p)}
          ${seqNav(list.length)}
          ${outStrip()}
        </main>`;
    }

    return `
      ${gameBar(true)}
      <main class="wrap screen">
        ${roundBadge()}
        ${step}
        ${pcard(p, { big: true })}
        <section class="task">
          <div class="task-cat">Вопрос</div>
          <div class="task-text">${esc(QUESTIONS[game.q[p.id]] || QUESTIONS[0])}</div>
          <button class="swap" data-act="newQ">↻ Другой вопрос</button>
        </section>
        <p class="hint center">${esc(game.guesser)} может задать и свой вопрос. Петь и напевать в ответ нельзя.</p>
        ${timerHtml(prefs.talkTime)}
        ${seqNav(list.length)}
        ${outStrip()}
      </main>`;
  }

  function viewPick() {
    const r = curRound();
    const list = alive();
    const ready = game.picked.length === r.kills;
    const names = game.picked.map((id) => byId(id).name).join(', ');
    return `
      ${gameBar(true)}
      <main class="wrap wide screen setup">
        ${roundBadge()}
        <h2 class="h center">Кого убираем?</h2>
        <p class="lead-sm center"><b>${esc(game.guesser)}</b>, выберите ${r.kills === 1 ? 'одного исполнителя' : `${r.kills} исполнителей`}. Цель — оставить в финале настоящего певца.</p>
        <div class="pgrid">${list.map((p) => pcard(p, { act: 'pick', sel: game.picked.includes(p.id) })).join('')}</div>
        ${outStrip()}
        <div class="sticky-cta">
          <button class="btn primary" data-act="confirmPick" ${ready ? '' : 'disabled'}>${ready ? `Убрать: ${esc(names)}` : `Выбрано ${game.picked.length} из ${r.kills}`}</button>
          <button class="swap center-self" data-act="backToRound">← Вернуться к раунду</button>
        </div>
      </main>`;
  }

  function rollHtml() {
    return `
      <div class="roll" aria-live="polite"><span>?</span></div>
      <p class="center soft">Барабанная дробь…</p>`;
  }

  function viewTruth() {
    const p = byId(game.picked[game.ti]);
    const head = `
      ${gameBar(true)}
      <main class="wrap screen">
        <div class="badge">Момент истины</div>
        ${pcard(p, { big: true })}`;
    if (ui.rolling) return `${head}${rollHtml()}</main>`;

    if (!game.shown) {
      return `${head}
        <p class="lead center">${esc(p.name)} выходит к микрофону и поёт вживую. Сейчас всё станет ясно.</p>
        ${playerHtml('full', p)}
        <button class="btn primary xl" data-act="reveal">Узнать правду</button>
      </main>`;
    }

    const fake = p.role === 'fake';
    let next;
    if (game.ti + 1 < game.picked.length) next = `Следующий: ${esc(byId(game.picked[game.ti + 1]).name)} →`;
    else if (game.r + 1 < game.plan.length) next = `К раунду ${game.r + 2} →`;
    else next = 'К финалу →';
    return `${head}
        ${stamp(p.role)}
        <p class="lead center">${fake
          ? `Интуиция не подвела: ${esc(p.name)} петь не умеет.`
          : `Ошибка: ${esc(p.name)} правда умеет петь — и покидает шоу.`}</p>
        <p class="delta-line ${fake ? 'up' : 'flat'}">${fake ? `+${money(STEP)} в банк` : 'Банк не меняется'}</p>
        <button class="btn primary" data-act="afterTruth">${next}</button>
      </main>`;
  }

  function viewOffer() {
    const f = finalist();
    return `
      ${gameBar(true)}
      <main class="wrap screen">
        <div class="badge">Финал</div>
        <h2 class="who">Остался один</h2>
        ${pcard(f, { big: true })}
        <p class="lead center">В банке ${money(game.bank)}. Забрать их сейчас — или рискнуть?</p>
        <p class="center soft">Если ${esc(f.name)} правда поёт, вы выигрываете ${money(JACKPOT)}. Если это самозванец — миллион уходит ему, а банк сгорает.</p>
        <div class="stack">
          <button class="btn primary xl" data-act="risk">Рискнуть</button>
          <button class="btn" data-act="keep">Забрать ${money(game.bank)}</button>
        </div>
      </main>`;
  }

  function viewFinal() {
    const f = finalist();
    const head = `
      ${gameBar(true)}
      <main class="wrap screen">
        <div class="badge">Финальный дуэт</div>
        ${pcard(f, { big: true })}`;
    if (ui.rolling) return `${head}${rollHtml()}</main>`;
    return `${head}
        <p class="lead center">${esc(game.guesser)} и ${esc(f.name)} поют вместе. Хватит первой ноты.</p>
        <p class="delta-line ${game.risk ? 'up' : 'flat'}">${game.risk
          ? `На кону ${money(JACKPOT)}`
          : `${money(game.bank)} уже ваши — проверим, не зря ли вы остановились`}</p>
        ${playerHtml('full', f)}
        <button class="btn primary xl" data-act="reveal">Узнать правду</button>
      </main>`;
  }

  function viewOver() {
    const f = finalist();
    const o = outcome();
    const singer = f.role === 'singer';
    let title;
    let text;
    if (game.risk && singer) {
      title = `${money(JACKPOT)}!`;
      text = `Интуиция не подвела: ${esc(f.name)} правда поёт. ${esc(game.guesser)} забирает главный приз.`;
    } else if (game.risk) {
      title = 'Вас провели';
      text = `${esc(f.name)} петь не умеет — и уносит ${money(JACKPOT)}. ${esc(game.guesser)} остаётся ни с чем.`;
    } else if (singer) {
      title = money(game.bank);
      text = `${esc(game.guesser)} забирает банк. А мог быть миллион: ${esc(f.name)} правда поёт.`;
    } else {
      title = money(game.bank);
      text = `Чутьё сработало: ${esc(f.name)} — самозванец, а ${esc(game.guesser)} вовремя забирает банк.`;
    }
    return `
      ${gameBar(false)}
      <main class="wrap screen final ${o.good ? 'ok' : 'fail'}">
        <div class="crown">${o.good ? '🏆' : '🎭'}</div>
        ${stamp(f.role)}
        <h2 class="title sm">${title}</h2>
        <p class="lead center">${text}</p>
        <section class="group">
          <h3 class="h3">Кто был кем</h3>
          <ul class="scores">${game.performers.map((p) => `
            <li>
              <span class="place">${p.id + 1}</span>
              <span class="pname">${esc(p.name)}</span>
              <span class="hint">${p.out ? `раунд ${p.outRound + 1}` : 'финалист'}</span>
              <span class="delta ${p.role === 'singer' ? 'up' : 'down'}">${p.role === 'singer' ? '🎤 певец' : '🎭 самозванец'}</span>
            </li>`).join('')}
          </ul>
        </section>
        <button class="btn primary" data-act="again">Сыграть ещё</button>
        <button class="btn" data-act="quit">В меню</button>
      </main>`;
  }

  function viewModal() {
    if (ui.modal !== 'menu' || !game) return '';
    return `
      <div class="modal" data-act="closeModal">
        <div class="modal-card" role="dialog" aria-label="Меню">
          <h3 class="h3">Пауза</h3>
          <p class="hint">Игра сохраняется в браузере — можно выйти и вернуться с главного экрана.</p>
          <button class="btn primary" data-act="closeModal">Играть дальше</button>
          <button class="btn" data-act="quit">Выйти в меню</button>
          <button class="btn" data-act="drop">Завершить игру</button>
        </div>
      </div>`;
  }

  function render() {
    let html;
    let dark = false;
    if (ui.screen === 'game' && game) {
      const views = {
        secret: viewSecret, secretBad: viewSecretBad, ready: viewReady, intro: viewIntro,
        round: viewRound, pick: viewPick, truth: viewTruth, offer: viewOffer,
        final: viewFinal, over: viewOver,
      };
      dark = DARK_PHASES.includes(game.phase);
      html = (views[game.phase] || viewIntro)();
    } else if (ui.screen === 'setup') html = viewSetup();
    else if (ui.screen === 'rules') html = viewRules();
    else if (ui.screen === 'playlist') html = viewPlaylist();
    else html = viewHome();
    document.body.classList.toggle('dark', dark);
    app.innerHTML = html + viewModal();
    mountPlayer();
  }

  // ---------- действия ----------
  function go(screen) {
    stopRun();
    if (ui.screen === 'playlist' && screen !== 'playlist') {
      stopAudio();
      pl.key = null;
    }
    ui.screen = screen;
    ui.modal = null;
    ui.err = '';
    if (screen === 'game' && game && !game.over) wakeOn();
    else wakeOff();
    persist();
    render();
    window.scrollTo(0, 0);
  }
  function step() {
    stopRun();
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
    again: () => { game = null; go('setup'); },
    drop: () => { game = null; go('home'); },
    sound: () => {
      prefs.sound = !prefs.sound;
      persist();
      if (prefs.sound) sfx.cd();
      if (run.deadline || ui.rolling) return; // не сбиваем таймер и барабанную дробь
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
    addP: () => {
      if (prefs.names.length >= MAX_P) return;
      prefs.names.push('');
      persist();
      render();
      const inputs = app.querySelectorAll('[data-in="name"]');
      if (inputs.length) inputs[inputs.length - 1].focus();
    },
    removeP: (el) => {
      if (prefs.names.length <= MIN_P) return;
      prefs.names.splice(Number(el.dataset.i), 1);
      persist();
      render();
    },
    set: (el) => {
      prefs[el.dataset.key] = Number(el.dataset.val);
      persist();
      render();
    },
    start: () => {
      sfx.tap();
      startGame();
      go('game');
    },

    // тайные анкеты
    secretOpen: () => { game.sstep = 'form'; ui.err = ''; ui.idea = -1; step(); },
    role: (el) => {
      byId(game.si).role = el.dataset.val;
      ui.err = '';
      persist();
      render();
    },
    idea: () => {
      ui.idea = (ui.idea + 1 + rnd(CLUE_IDEAS.length - 1)) % CLUE_IDEAS.length;
      render();
    },
    secretDone: () => {
      const p = byId(game.si);
      p.clue = p.clue.trim();
      if (!p.role) ui.err = 'Отметьте, певец вы или самозванец.';
      else if (hasClueRound() && !p.clue) ui.err = 'Нужна улика — хотя бы одна фраза о себе.';
      else ui.err = '';
      if (ui.err) {
        render();
        return;
      }
      sfx.tap();
      ui.idea = -1;
      if (game.si + 1 < game.performers.length) {
        game.si += 1;
        game.sstep = 'pass';
      } else {
        const singers = game.performers.filter((x) => x.role === 'singer').length;
        game.phase = singers === 0 || singers === game.performers.length ? 'secretBad' : 'ready';
      }
      step();
    },
    secretRedo: () => {
      game.performers.forEach((p) => { p.role = null; });
      game.si = 0;
      game.sstep = 'pass';
      game.phase = 'secret';
      step();
    },
    showStart: () => { sfx.cd(); enterRound(); step(); },

    // раунды
    roundStart: () => { sfx.cd(); game.phase = 'round'; step(); },
    prev: () => { game.cur = Math.max(0, game.cur - 1); step(); },
    next: () => { game.cur += 1; step(); },
    newPose: () => {
      game.pose = (game.pose + 1 + rnd(POSES.length - 1)) % POSES.length;
      persist();
      render();
    },
    newQ: () => {
      const p = alive()[game.cur];
      if (!p) return;
      game.q[p.id] = newQuestion(game.q[p.id]);
      persist();
      render();
    },
    flip: (el) => {
      const id = Number(el.dataset.id);
      if (!game.flipped.includes(id)) game.flipped.push(id);
      sfx.tap();
      persist();
      render();
    },
    flipAll: () => {
      game.flipped = alive().map((p) => p.id);
      persist();
      render();
    },
    timer: (el) => {
      if (run.deadline) {
        stopTimer();
        render();
        return;
      }
      const sec = Number(el.closest('[data-sec]').dataset.sec);
      run.total = sec * 1000;
      run.deadline = performance.now() + run.total;
      run.lastSec = sec;
      el.textContent = '↺ Сбросить';
      sfx.cd();
      run.raf = requestAnimationFrame(timerLoop);
    },

    // выбор и момент истины
    toPick: () => { game.phase = 'pick'; game.picked = []; step(); },
    backToRound: () => { game.phase = 'round'; step(); },
    pick: (el) => {
      const id = Number(el.dataset.id);
      const kills = curRound().kills;
      const at = game.picked.indexOf(id);
      if (at >= 0) game.picked.splice(at, 1);
      else if (game.picked.length < kills) game.picked.push(id);
      else if (kills === 1) game.picked = [id];
      else {
        buzz(40);
        return;
      }
      sfx.tap();
      persist();
      render();
    },
    confirmPick: () => {
      if (game.picked.length !== curRound().kills) return;
      game.phase = 'truth';
      game.ti = 0;
      game.shown = false;
      step();
    },
    reveal: () => {
      if (ui.rolling) return;
      if (game.phase !== 'truth' && game.phase !== 'final') return;
      stopAudio();
      ui.rolling = true;
      sfx.roll();
      render();
      run.roll = setTimeout(() => {
        run.roll = 0;
        ui.rolling = false;
        commitReveal();
      }, ROLL_MS);
    },
    afterTruth: () => { afterTruth(); step(); },
    risk: () => { game.risk = true; game.phase = 'final'; sfx.cd(); step(); },
    keep: () => { game.risk = false; game.phase = 'final'; sfx.tap(); step(); },

    // плеер
    playToggle: () => togglePlay(),
    seekBy: (el) => seekTo((audio.currentTime || 0) + Number(el.dataset.d)),
    fragStart: (el) => {
      prefs.fragStart = Number(el.dataset.val);
      persist();
      seekTo(prefs.fragStart);
      render();
    },
    karaoke: () => {
      pl.karaoke = !pl.karaoke;
      applyKaraoke();
      render();
    },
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
  };

  const inputs = {
    guesser: (el) => { prefs.guesser = el.value; save(LS_PREFS, prefs); },
    name: (el) => { prefs.names[Number(el.dataset.i)] = el.value; save(LS_PREFS, prefs); },
    clue: (el) => { byId(game.si).clue = el.value; save(LS_GAME, game); },
    seek: (el) => { pl.seeking = true; seekTo(Number(el.value)); },
  };

  const changes = {
    seek: () => { pl.seeking = false; },
    track: (el) => {
      const p = byId(Number(el.dataset.id));
      p.track = el.value || null;
      persist();
      if (game.phase !== 'secret') render();
    },
    files: async (el) => {
      const pid = el.dataset.id;
      const ids = await addFiles(el.files);
      el.value = '';
      if (ids.length && pid != null && game && byId(Number(pid))) {
        byId(Number(pid)).track = ids[0];
        persist();
      }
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
    if (e.key === 'Enter' && e.target.matches('input[type="text"]')) e.target.blur();
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.file-btn')) {
      e.preventDefault();
      e.target.querySelector('input').click();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || e.repeat) return;
    if (e.target.closest && e.target.closest('input, textarea, select, button, summary, label')) return;
    if (!document.getElementById('pl-play')) return;
    e.preventDefault();
    togglePlay();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && ui.screen === 'game' && game && !game.over) wakeOn();
  });

  render();
  loadTracks();
})();

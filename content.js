// Reel Brake content script. State rules live in logic.js (RB), copy in packs.js (RB_PACKS).
// This file only watches the page, runs the actions RB returns, and draws overlays.
(() => {
  const C = RB.CONFIG;
  const P = RB_PACKS;
  const log = (...a) => C.DEBUG && console.log('[reel-brake]', ...a);
  const warn = (code, ...a) => console.warn(`[reel-brake] ${code}`, ...a); // always on, see README troubleshooting
  const cfg = () => ({
    budget: C.DEV ? 1 : C.DEFAULT_BUDGET,
    offsets: C.DEV ? C.DEV_OFFSETS : C.OFFSETS,
    idleMs: C.IDLE_MIN * 60000,
    stagesOn: C.STAGES_ON,
  });
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  const today = () => RB.dateKey(new Date());
  const onReels = () => !!RB.matchReel(location.pathname);
  const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const videos = () => document.querySelectorAll('video');

  let state = null;
  let lastHref = '';
  let lastTick = null;
  let lastFlush = 0;
  let writes = Promise.resolve();
  let timer = 0;
  let enteredReelsAt = 0;
  let warnedNoVideo = false;
  let creditsUp = false;
  let dead = false;

  // ---------- storage: load once, then memory is the truth; writes go through one queue ----------
  function save() {
    const snapshot = state;
    writes = writes
      .then(() => chrome.storage.local.set({ rb: snapshot }))
      .catch((e) => warn('RB_STORAGE_FAIL', e && e.message)); // next save retries with the whole state
  }

  function guard(fn) {
    return (...args) => {
      if (dead || !state) return;
      try {
        fn(...args);
      } catch (e) {
        console.error('[reel-brake]', e);
      }
    };
  }

  // ---------- audio: every saved value is per <video> ----------
  const savedMute = new Map();
  const savedVol = new Map();
  let ducking = false;

  function mute(v) {
    if (!savedMute.has(v)) savedMute.set(v, v.muted);
    v.muted = true;
  }
  function duck(v) {
    if (!savedVol.has(v)) savedVol.set(v, v.volume);
    v.volume = 0.2;
  }
  function restore(map, key) {
    for (const [v, val] of map) if (v.isConnected) v[key] = val;
    map.clear();
  }
  const pitchOn = () => onReels() && stageNow() >= 3;
  function pitch(v) {
    if (v.playbackRate === 0.85) return; // also stops the ratechange loop
    v.preservesPitch = false;
    v.playbackRate = 0.85;
    v.dataset.rbPitch = '1';
  }
  function unpitchAll() {
    document.querySelectorAll('video[data-rb-pitch]').forEach((v) => {
      v.playbackRate = 1;
      v.preservesPitch = true;
      delete v.dataset.rbPitch;
    });
  }

  const onPlay = guard((e) => {
    const v = e.target;
    if (!(v instanceof HTMLVideoElement)) return;
    if (creditsUp) v.pause();
    if (hideO) mute(v);
    if (ducking) duck(v);
    if (pitchOn()) pitch(v);
  });
  const onRate = guard((e) => {
    if (e.target instanceof HTMLVideoElement && pitchOn()) pitch(e.target);
  });

  // ---------- overlays: one shadow root so Instagram's CSS can't touch them ----------
  const host = document.createElement('reel-brake-root');
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
  const root = host.attachShadow({ mode: 'open' });
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = chrome.runtime.getURL('overlay.css');
  root.append(css);
  document.documentElement.append(host);

  const open = new Set();
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text; // textContent only, never innerHTML
    return n;
  }
  const tag = () => el('span', 'rb-tag', 'Reel Brake');

  function overlay(cls, { ms, focus, role = 'status', label, onClose } = {}) {
    const node = el('div', 'rb ' + cls);
    node.setAttribute('role', role);
    if (label) node.setAttribute('aria-label', label);
    let t = 0;
    const o = {
      node,
      prev: focus ? document.activeElement : null,
      canEsc: () => true,
      close() {
        if (o.closed) return;
        o.closed = true;
        clearTimeout(t);
        open.delete(o);
        node.classList.add('rb-out');
        setTimeout(() => node.remove(), 350);
        onClose && onClose();
        if (o.prev && o.prev.isConnected) o.prev.focus({ preventScroll: true });
      },
      restart(newMs) {
        clearTimeout(t);
        t = setTimeout(o.close, newMs);
      },
    };
    root.append(node);
    open.add(o);
    if (ms) o.restart(ms);
    if (focus) {
      node.tabIndex = -1;
      requestAnimationFrame(() => (node.querySelector('button:not([disabled])') || node).focus({ preventScroll: true }));
    }
    return o;
  }

  function closeAll() {
    for (const o of [...open]) o.close();
  }

  // ---------- picker: how many reels this session ----------
  let pickerO = null;
  function showPicker() {
    if (pickerO) return;
    const s = state.session;
    pickerO = overlay('rb-picker', { focus: true, role: 'dialog', label: 'Reel Brake: how many reels this time', onClose: () => (pickerO = null) });
    const n = pickerO.node;
    n.append(el('div', 'rb-picker-title', 'How many reels this time?'));
    const row = el('div', 'rb-chips');
    for (const b of C.DEV ? [1, ...C.BUDGET_CHOICES] : C.BUDGET_CHOICES) {
      const chip = el('button', 'rb-chip' + (b === s.budget ? ' rb-on' : ''), String(b));
      chip.type = 'button';
      chip.addEventListener('click', () => choose(b));
      row.append(chip);
    }
    n.append(row);
    const form = el('form', 'rb-custom');
    const input = el('input');
    Object.assign(input, { type: 'number', min: 1, max: 500, placeholder: 'custom' });
    input.setAttribute('aria-label', 'Custom number of reels');
    const go = el('button', 'rb-go', 'Set');
    form.append(input, go);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const v = Math.round(Number(input.value));
      if (v >= 1 && v <= 500) choose(v);
    });
    // Keys typed here shouldn't drive Instagram's shortcuts.
    form.addEventListener('keydown', (e) => e.key !== 'Escape' && e.stopPropagation());
    n.append(form, el('div', 'rb-sub', pick(P.picker)), tag());
  }
  const choose = guard((b) => {
    const r = RB.setBudget(state, b, Date.now(), cfg());
    state = r.state;
    save();
    log('budget', b);
    if (pickerO) pickerO.close();
    r.actions.forEach(run);
    render();
  });

  // ---------- stages ----------
  function potato() {
    const o = overlay('rb-sticker', { ms: 2600 });
    o.node.append(el('span', 'rb-emoji', '🥔'), el('span', null, `144p potato mode unlocked (reel ${state.session.count})`), tag());
  }

  // ---------- sound: made in code (no audio files, no copyrighted clips) ----------
  // Silent until the page has had a click or key press (Chrome's autoplay rule); visuals carry it then.
  let ac = null;
  function audio() {
    if (!C.SOUND_ON) return null;
    try {
      ac = ac || new AudioContext();
      if (ac.state === 'suspended') ac.resume();
      return ac;
    } catch (e) {
      return null;
    }
  }
  function note(freq, at, dur, { type = 'sine', vol = 0.18, to } = {}) {
    const a = audio();
    if (!a) return;
    const t = a.currentTime + at;
    const o = a.createOscillator();
    const g = a.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(a.destination);
    o.start(t);
    o.stop(t + dur + 0.05);
  }
  function noise(at, dur, { from = 800, to = 800, vol = 0.25, q = 1 } = {}) {
    const a = audio();
    if (!a) return;
    const t = a.currentTime + at;
    const buf = a.createBuffer(1, Math.ceil(a.sampleRate * dur), a.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const src = a.createBufferSource();
    const f = a.createBiquadFilter();
    const g = a.createGain();
    src.buffer = buf;
    f.type = 'bandpass';
    f.Q.value = q;
    f.frequency.setValueAtTime(from, t);
    f.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + dur * 0.3);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(a.destination);
    src.start(t);
  }
  const sfx = {
    whistle() {
      note(740, 0, 0.9, { type: 'triangle', vol: 0.12 });
      note(932, 0, 0.9, { type: 'triangle', vol: 0.1 });
    },
    chuks(n) {
      for (let i = 0; i < n; i++) noise(0.9 + i * 0.32, 0.16, { from: 2200, to: 500, vol: 0.35, q: 0.8 });
    },
    chime() {
      note(784, 0, 0.6, { vol: 0.14 });
      note(622, 0.45, 0.9, { vol: 0.14 });
    },
    jet() {
      noise(2.3, 3.6, { from: 300, to: 2600, vol: 0.3, q: 0.6 });
    },
    boom() {
      note(110, 0, 0.7, { vol: 0.5, to: 38 });
    },
    pop() {
      note(1200, 0, 0.12, { type: 'square', vol: 0.06, to: 600 });
    },
  };
  // An original little marimba loop, not any phone's real ringtone.
  function ringtone() {
    const play = () => [659, 784, 988, 784, 659, 988].forEach((f, i) => note(f, i * 0.16, 0.22, { type: 'triangle', vol: 0.16 }));
    play();
    const id = setInterval(play, 1900);
    return () => clearInterval(id);
  }

  // ---------- stage 2: train or plane, ~6 s ----------
  function transition() {
    const plane = Math.random() < 0.5;
    const o = overlay(plane ? 'rb-plane' : 'rb-train', { ms: plane ? 7000 : 6400 });
    o.node.setAttribute('aria-hidden', 'true');
    (plane ? planeScene : trainScene)(o.node);
    o.node.append(tag());
  }

  function wheels(n) {
    const w = el('div', 'rb-wheels');
    for (let i = 0; i < n; i++) w.append(el('div', 'rb-wheel'));
    return w;
  }

  function trainScene(n) {
    const caption = el('div', 'rb-meme rb-transition-text', pick(P.train));
    const chuk = el('div', 'rb-chuk');
    for (let i = 0; i < 3; i++) chuk.append(el('span', null, 'CHUK'));
    const track = el('div', 'rb-track');
    const consist = el('div', 'rb-consist');
    const engine = el('div', 'rb-engine');
    const smoke = el('div', 'rb-smoke');
    for (let i = 0; i < 6; i++) smoke.append(el('span'));
    engine.append(
      smoke,
      el('div', 'rb-chimney'),
      el('div', 'rb-boiler'),
      el('div', 'rb-cab', '🫣'),
      el('div', 'rb-lamp'),
      el('div', 'rb-cowcatcher'),
      wheels(3)
    );
    consist.append(engine);
    const riders = ['📱😵‍💫🤳', '🧟🧟‍♀️🧟‍♂️', '😴📱🥱'];
    for (const r of riders) {
      const car = el('div', 'rb-car');
      const wins = el('div', 'rb-windows');
      for (const ch of Array.from(new Intl.Segmenter().segment(r), (s) => s.segment)) wins.append(el('span', null, ch));
      car.append(el('div', 'rb-car-roof'), wins, el('div', 'rb-car-label', 'REELS EXPRESS'), wheels(2));
      consist.append(car);
    }
    track.append(consist);
    n.append(caption, chuk, track);
    sfx.whistle();
    sfx.chuks(12);
    // A little rumble while the engine passes the middle of the screen.
    setTimeout(() => document.documentElement.classList.add('rb-shake'), 1700);
    setTimeout(() => document.documentElement.classList.remove('rb-shake'), 3600);
  }

  function planeScene(n) {
    const board = el('div', 'rb-board');
    const rows = [
      ['FLIGHT', 'RB-404'],
      ['TO', 'REAL LIFE'],
      ['GATE', String(state.session.count)],
      ['STATUS', 'BOARDING'],
    ];
    rows.forEach(([k, v], r) => {
      const row = el('div', 'rb-board-row');
      row.append(el('span', 'rb-board-key', k));
      const val = el('span', 'rb-board-val');
      [...v].forEach((ch, i) => {
        const cell = el('span', 'rb-flap', ch);
        cell.style.animationDelay = `${0.15 + r * 0.12 + i * 0.05}s`;
        val.append(cell);
      });
      row.append(val);
      board.append(row);
    });
    const sky = el('div', 'rb-sky');
    for (let i = 0; i < 7; i++) {
      const c = el('div', 'rb-cloud');
      c.style.top = `${8 + i * 12}%`;
      c.style.animationDelay = `${2.1 + (i % 3) * 0.35}s`;
      c.style.setProperty('--s', String(0.6 + (i % 4) * 0.25));
      sky.append(c);
    }
    const runway = el('div', 'rb-runway');
    const jet = el('div', 'rb-jet');
    jet.append(el('div', 'rb-contrail'), el('div', 'rb-tail'), el('div', 'rb-wing rb-wing-far'), el('div', 'rb-fuselage', 'RB'), el('div', 'rb-wing'), el('div', 'rb-engine-pod'));
    sky.append(runway, jet);
    n.append(sky, board, el('div', 'rb-meme rb-transition-text rb-late', pick(P.plane)));
    sfx.chime();
    sfx.jet();
  }

  // ---------- stage 3: fake incoming call ----------
  speechSynthesis.getVoices(); // first call makes Chrome start loading voices
  function pickVoice() {
    const vs = speechSynthesis.getVoices();
    return vs.find((v) => v.lang === 'en-IN') || vs.find((v) => v.lang === 'hi-IN') || null; // null = default voice
  }
  function speak(line, ms) {
    if (!C.VOICE_ON) return;
    const u = new SpeechSynthesisUtterance(line);
    const v = pickVoice();
    if (v) {
      u.voice = v;
      u.lang = v.lang;
    }
    speak.last = u; // keep a reference so it isn't garbage-collected mid-speech
    // Chrome sometimes fires neither end nor error; never let speech run past the call.
    setTimeout(() => speak.last === u && speechSynthesis.cancel(), ms + 2000);
    speechSynthesis.speak(u);
  }

  function fakeCall() {
    const c = pick(P.callers);
    const timers = [];
    const later = (fn, ms) => timers.push(setTimeout(() => !o.closed && fn(), ms));
    let stopRing = () => {};
    ducking = true;
    videos().forEach((v) => !v.paused && duck(v));
    const o = overlay('rb-call', {
      focus: true,
      role: 'dialog',
      label: `Incoming call from ${c.name}`,
      onClose: () => {
        timers.forEach(clearTimeout);
        stopRing();
        if (speak.last) speechSynthesis.cancel();
        speak.last = null;
        ducking = false;
        restore(savedVol, 'volume');
      },
    });
    const phone = el('div', 'rb-phone');
    const status = el('div', 'rb-call-status', 'incoming call…');
    const avatar = el('div', 'rb-avatar', c.avatar);
    const body = el('div', 'rb-call-body');
    const actions = el('div', 'rb-call-actions');
    const btn = (cls, icon, label, fn) => {
      const wrap = el('div', 'rb-call-btn');
      const b = el('button', cls, icon);
      b.type = 'button';
      b.setAttribute('aria-label', label);
      b.addEventListener('click', fn);
      wrap.append(b, el('span', null, label));
      return wrap;
    };
    const declineBtn = btn('rb-decline', '📞', 'Decline', () => texted('declined'));
    actions.append(declineBtn, btn('rb-accept', '📞', 'Accept', answered));
    phone.append(status, avatar, el('div', 'rb-caller', c.name), el('div', 'rb-call-sub', c.sub), body, actions, tag());
    o.node.append(phone);
    o.esc = () => texted('declined');
    stopRing = ringtone();
    later(() => texted('missed'), 12000);

    function answered() {
      stopRing();
      phone.classList.add('rb-in-call');
      actions.replaceChildren(btn('rb-decline', '📞', 'End', () => o.close()));
      const t0 = Date.now();
      const tick = () => {
        const s = Math.floor((Date.now() - t0) / 1000);
        status.textContent = `0${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
        later(tick, 500);
      };
      tick();
      const line = pick(c.pack === 'desi' ? P.desi : P.global);
      const bubble = el('div', 'rb-meme rb-call-line');
      body.replaceChildren(bubble);
      const words = line.split(' ');
      words.forEach((w, i) => later(() => bubble.append((i ? ' ' : '') + w), 300 + i * 260));
      const ms = 300 + words.length * 260;
      speak(line, ms + 2000);
      later(() => {
        status.textContent = 'call ended';
        phone.classList.add('rb-ended');
      }, ms + 2400);
      later(() => o.close(), ms + 3600);
    }

    function texted(why) {
      stopRing();
      o.esc = null;
      phone.classList.add('rb-texting');
      status.textContent = why === 'missed' ? `Missed call · ${c.name}` : 'call declined';
      actions.replaceChildren();
      const msg = el('div', 'rb-msg');
      const typing = el('div', 'rb-typing');
      for (let i = 0; i < 3; i++) typing.append(el('span'));
      msg.append(el('div', 'rb-msg-from', c.name), typing);
      body.replaceChildren(msg);
      later(() => {
        typing.replaceWith(el('div', 'rb-msg-text', pick(c.texts)));
        sfx.boom();
      }, 1400);
      later(() => o.close(), 6000);
    }
  }

  function credits() {
    creditsUp = true;
    videos().forEach((v) => v.pause());
    const t0 = Date.now();
    const s = state.session;
    const o = overlay('rb-credits', {
      focus: true,
      role: 'dialog',
      label: 'Reel Brake: the end',
      onClose: () => (creditsUp = false),
    });
    o.canEsc = () => Date.now() - t0 > 3000;
    const showCard = () => {
      o.node.replaceChildren(card(s, o, t0));
      (o.node.querySelector('button:not([disabled])') || o.node).focus({ preventScroll: true });
    };
    if (reducedMotion()) return showCard();
    const roll = el('div', 'rb-roll');
    roll.append(el('div', 'rb-roll-title', 'THE END'), el('div', 'rb-roll-sub', 'a Reel Brake production'));
    const lines = [...P.credits].sort(() => Math.random() - 0.5).slice(0, 7);
    for (const l of lines) {
      const [role, name] = l.split(' — ');
      const row = el('div', 'rb-roll-row');
      row.append(el('span', 'rb-roll-role', name ? role : ''), el('span', 'rb-roll-name', name || role));
      roll.append(row);
    }
    o.node.append(roll);
    setTimeout(() => !o.closed && showCard(), 8000);
  }

  function card(s, o, t0) {
    const wrap = el('div', 'rb-card');
    const mins = s.seconds / 60;
    const m = RB.metres(s.px);
    const d = RB.convert(m, RB.DIST_UNITS);
    const t = RB.convert(mins, RB.TIME_UNITS);
    const stat = (big, unit, conv) => {
      const b = el('div', 'rb-stat');
      b.append(el('div', 'rb-big', String(big)), el('div', 'rb-unit', unit));
      if (conv) b.append(el('div', 'rb-conv', conv));
      return b;
    };
    const wk = RB.week(state, today());
    wrap.append(
      el('div', 'rb-card-kicker', 'this session'),
      stat(s.count, s.count === 1 ? 'reel' : 'reels'),
      stat(RB.fmt(mins), 'minutes', `= ${t.n} ${t.unit}`),
      stat(RB.fmt(m), 'metres of scrolling', `= ${d.n} ${d.unit}`),
      el('div', 'rb-row', `Today: ${state.reels} reels`),
      el('div', 'rb-row', `This week: ${wk.reels} reels · ${RB.fmt(wk.seconds / 60)} min`)
    );
    const btn = el('button', 'rb-stop', 'Okay, I’ll stop 😭');
    btn.type = 'button';
    const wait = 3000 - (Date.now() - t0);
    if (wait > 0) {
      btn.disabled = true;
      setTimeout(() => (btn.disabled = false), wait);
    }
    btn.addEventListener('click', () => o.close()); // video stays paused
    wrap.append(btn, tag());
    return wrap;
  }

  let hideO = null;
  function hideReel() {
    videos().forEach(mute);
    if (hideO) {
      // Stacked hides: keep each video's first saved value, restart the clock and the bar.
      hideO.restart(2000);
      const bar = hideO.node.querySelector('.rb-bar');
      bar.replaceWith(bar.cloneNode(true));
      return;
    }
    hideO = overlay('rb-hide', {
      ms: 2000,
      onClose: () => {
        hideO = null;
        restore(savedMute, 'muted');
      },
    });
    hideO.node.append(el('div', 'rb-hide-line', pick(P.hide)), el('div', 'rb-bar'), tag());
  }

  function run(a) {
    log('action', a.type, a.n || '', 'session', state.session && state.session.count);
    if (a.type === 'session') {
      closeAll();
      unpitchAll();
      if (onReels()) showPicker();
    } else if (a.type === 'hide') hideReel();
    else if (a.type === 'stage') [potato, transition, fakeCall, credits][a.n - 1]();
  }

  // ---------- page state ----------
  function stageNow() {
    const s = state && state.session;
    return C.STAGES_ON && RB.sessionActive(s, Date.now(), cfg().idleMs) ? RB.currentStage(s) : 0;
  }

  function render() {
    const n = onReels() ? stageNow() : 0;
    const h = document.documentElement;
    for (let i = 1; i <= 4; i++) h.classList.toggle('rb-stage-' + i, i === n);
    if (n >= 3) videos().forEach(pitch);
    else unpitchAll();
  }

  function leaveReels() {
    closeAll();
    restore(savedMute, 'muted');
    restore(savedVol, 'volume');
    creditsUp = false;
  }

  function onNav(now) {
    if (!onReels()) {
      leaveReels();
      render();
      return;
    }
    enteredReelsAt = now;
    const r = RB.onReel(state, RB.matchReel(location.pathname), today(), now, innerHeight, cfg());
    if (r.state !== state) {
      state = r.state;
      save();
      log('reel', state.reels, 'today, session', state.session.count, '/', state.session.budget);
    }
    r.actions.forEach(run);
    render();
  }

  const tick = guard(() => {
    if (!chrome.runtime || !chrome.runtime.id) return teardown();
    const now = Date.now();
    const r = RB.onTick(state, now, lastTick, onReels(), document.visibilityState === 'visible', today(), cfg().idleMs);
    state = r.state;
    lastTick = r.lastTick;
    // Polling: Instagram is a single-page app and our isolated world can't hook its pushState.
    // shortcut: reels skipped in under 500 ms aren't seen, so the count is a lower bound.
    if (location.href !== lastHref) {
      lastHref = location.href;
      onNav(now);
    }
    if (now - lastFlush > 5000) {
      lastFlush = now;
      save();
    }
    if (onReels() && !warnedNoVideo && !document.querySelector('video') && now - Math.max(enteredReelsAt, (state.session && state.session.lastAt) || 0) > 30000) {
      warnedNoVideo = true;
      warn('RB_NO_VIDEO', `no <video> on ${location.pathname} for 30 s; Instagram may have changed its page`);
    }
  });

  const onKey = guard((e) => {
    // Alt+Shift+R: start a fresh session now (e.code, because Alt changes e.key on a Mac).
    if (e.altKey && e.shiftKey && e.code === 'KeyR') {
      e.preventDefault();
      e.stopPropagation();
      state = RB.restartSession(state, Date.now(), cfg());
      save();
      log('session restarted');
      run({ type: 'session' });
      render();
      return;
    }
    if (e.key !== 'Escape' || !open.size) return;
    const top = [...open].pop();
    e.stopPropagation();
    e.preventDefault();
    if (top.esc) top.esc();
    else if (top.canEsc()) top.close();
  });

  const onStorage = guard((changes, area) => {
    if (area === 'local' && changes.rb && changes.rb.newValue) {
      state = RB.merge(state, changes.rb.newValue);
      render();
    }
  });

  function teardown() {
    if (dead) return;
    dead = true;
    clearInterval(timer);
    document.removeEventListener('play', onPlay, true);
    document.removeEventListener('ratechange', onRate, true);
    window.removeEventListener('keydown', onKey, true);
    leaveReels();
    unpitchAll();
    for (let i = 1; i <= 4; i++) document.documentElement.classList.remove('rb-stage-' + i);
    document.documentElement.classList.remove('rb-shake');
    host.remove();
    warn('RB_CTX_INVALID', 'extension reloaded or removed; refresh this tab');
  }

  function start(saved) {
    state = saved || RB.initState(today());
    document.addEventListener('play', onPlay, true); // media events don't bubble; capture sees every video
    document.addEventListener('ratechange', onRate, true);
    window.addEventListener('keydown', onKey, true);
    try {
      chrome.storage.onChanged.addListener(onStorage);
    } catch (e) {
      warn('RB_STORAGE_FAIL', e.message);
    }
    timer = setInterval(tick, 500);
    tick();
    log('ready', state);
  }

  chrome.storage.local
    .get('rb')
    .then((r) => start(r.rb))
    .catch((e) => {
      warn('RB_STORAGE_FAIL', e && e.message);
      start(null);
    });
})();

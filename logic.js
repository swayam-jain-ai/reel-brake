// Reel Brake pure logic: no chrome.*, no DOM. Loaded first by the manifest, tested with `node --test`.

const CONFIG = {
  STAGES_ON: true,      // false = count only (3-day baseline)
  DEBUG: false,         // console.log('[reel-brake] …') on count/stage/reset
  DEV: false,           // budget 1 + offsets 0/1/2/3, to test every stage in 4 reels
  SOUND_ON: true,       // train whistle, ringtone, booms (made in code)
  VOICE_ON: false,      // robot voice reads the roast during the fake call (off: browser voices sound bad)
  DEFAULT_BUDGET: 10,   // reels per session when you don't pick
  BUDGET_CHOICES: [5, 10, 15, 20, 30],
  OFFSETS: [0, 5, 10, 20],    // potato, train/plane, voice, credits = budget + offset
  DEV_OFFSETS: [0, 1, 2, 3],
  IDLE_MIN: 20,         // a gap this long starts a new session
};

const CM_PER_PX = 2.54 / 96; // CSS px: 96 per inch
const MAX_DELTA_MS = 2000;   // longer gaps = sleep or throttled tab, not watching
const HISTORY_DAYS = 30;

// Each unit: size in metres or minutes. Assumption next to each.
const DIST_UNITS = [
  { size: 3, one: 'floor of a building', many: 'floors of a building' },   // ~3 m per floor
  { size: 20, one: 'cricket pitch', many: 'cricket pitches' },              // 20.12 m
  { size: 73, one: 'Qutub Minar', many: 'Qutub Minars' },                   // 72.5 m
  { size: 828, one: 'Burj Khalifa', many: 'Burj Khalifas' },                // 828 m
];
const TIME_UNITS = [
  { size: 1, one: "page of a book you didn't read", many: "pages of a book you didn't read" }, // ~1 page/min
  { size: 22, one: 'sitcom episode', many: 'sitcom episodes' },             // 22 min
  { size: 150, one: 'Bollywood movie', many: 'Bollywood movies' },          // ~2.5 h
];

const pad = (n) => String(n).padStart(2, '0');
// Local date, never toISOString (UTC would reset at 05:30 in India).
const dateKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function matchReel(pathname) {
  const m = /^\/reels?\/([^/]+)/.exec(pathname);
  return m && m[1] !== 'audio' ? m[1] : null;
}

const metres = (px) => (px * CM_PER_PX) / 100;
const fmt = (n) => (n < 10 ? Math.round(n * 10) / 10 : Math.round(n));

function convert(value, units, rand = Math.random) {
  const fits = units.filter((u) => value / u.size >= 1);
  const u = fits.length ? fits[Math.floor(rand() * fits.length)] : units[0];
  const n = fmt(value / u.size);
  return { n, unit: n === 1 ? u.one : u.many };
}

function initState(today) {
  return { date: today, seen: [], reels: 0, seconds: 0, px: 0, history: {}, session: null };
}

function newSession(now, cfg) {
  return { id: now, budget: cfg.budget, budgetAt: 0, count: 0, seconds: 0, px: 0, fired: [false, false, false, false], lastAt: now };
}

const sessionActive = (s, now, idleMs) => !!s && now - s.lastAt <= idleMs;
const currentStage = (s) => (s ? s.fired.lastIndexOf(true) + 1 : 0);

function writeHistory(state) {
  const history = { ...state.history, [state.date]: { reels: state.reels, seconds: state.seconds, px: state.px } };
  for (const k of Object.keys(history).sort().slice(0, -HISTORY_DAYS)) delete history[k];
  return { ...state, history };
}

// New day: today's counters and seen IDs reset; history and the session carry over.
function rollover(state, today) {
  if (state.date === today) return state;
  return writeHistory({ ...state, date: today, seen: [], reels: 0, seconds: 0, px: 0 });
}

// Highest unfired stage whose threshold is reached; lower ones get marked fired without playing.
function pickStage(session, offsets) {
  const fired = session.fired.slice();
  let stage = 0;
  for (let i = offsets.length - 1; i >= 0; i--) {
    if (session.count >= session.budget + offsets[i]) {
      if (!fired[i]) stage = i + 1;
      for (let j = 0; j <= i; j++) fired[j] = true;
      break;
    }
  }
  return { session: { ...session, fired }, stage };
}

// cfg = { budget, offsets, idleMs, stagesOn }
function onReel(state, id, today, now, innerHeight, cfg) {
  state = rollover(state, today);
  if (!id || state.seen.includes(id)) return { state, actions: [] };
  const actions = [];
  let s = state.session;
  if (!sessionActive(s, now, cfg.idleMs)) {
    s = newSession(now, cfg);
    actions.push({ type: 'session' });
  }
  s = { ...s, count: s.count + 1, px: s.px + innerHeight, lastAt: now };
  if (cfg.stagesOn) {
    const r = pickStage(s, cfg.offsets);
    s = r.session;
    if (r.stage) actions.push({ type: 'stage', n: r.stage });
    else if (s.fired[3]) actions.push({ type: 'hide' });
  }
  state = writeHistory({ ...state, seen: [...state.seen, id], reels: state.reels + 1, px: state.px + innerHeight, session: s });
  return { state, actions };
}

function setBudget(state, budget, now, cfg) {
  if (!state.session) return { state, actions: [] };
  const r = pickStage({ ...state.session, budget, budgetAt: now }, cfg.offsets);
  return { state: { ...state, session: r.session }, actions: r.stage && cfg.stagesOn ? [{ type: 'stage', n: r.stage }] : [] };
}

// Alt+Shift+R: fresh session now, count back to 0, no stages fired.
function restartSession(state, now, cfg) {
  return { ...state, session: newSession(now, cfg) };
}

// lastTick lives in memory only; null means "not watching", so a gap is never counted.
function onTick(state, now, lastTick, onReels, visible, today, idleMs) {
  state = rollover(state, today);
  const watching = onReels && visible;
  if (watching && lastTick != null && now - lastTick <= MAX_DELTA_MS) {
    const sec = (now - lastTick) / 1000;
    const s = state.session;
    state = writeHistory({
      ...state,
      seconds: state.seconds + sec,
      session: sessionActive(s, now, idleMs) ? { ...s, seconds: s.seconds + sec } : s,
    });
  }
  return { state, lastTick: watching ? now : null };
}

function week(state, today) {
  const keys = new Set();
  const d = new Date(today + 'T12:00:00');
  for (let i = 0; i < 7; i++) {
    keys.add(dateKey(d));
    d.setDate(d.getDate() - 1);
  }
  let reels = 0, seconds = 0;
  for (const [k, v] of Object.entries(state.history)) if (keys.has(k)) { reels += v.reels; seconds += v.seconds; }
  return { reels, seconds };
}

// Another tab wrote state: keep the larger numbers so nobody's history gets lost.
function merge(mine, other) {
  if (!other || other.date !== mine.date) return mine;
  const history = { ...other.history, ...mine.history };
  for (const [k, v] of Object.entries(other.history || {})) {
    const m = mine.history[k];
    if (m) history[k] = { reels: Math.max(m.reels, v.reels), seconds: Math.max(m.seconds, v.seconds), px: Math.max(m.px, v.px) };
  }
  let session = mine.session;
  const o = other.session;
  if (o && (!session || o.id > session.id)) session = o;
  else if (o && o.id === session.id) {
    session = {
      ...session,
      count: Math.max(session.count, o.count),
      seconds: Math.max(session.seconds, o.seconds),
      px: Math.max(session.px, o.px),
      lastAt: Math.max(session.lastAt, o.lastAt),
      fired: session.fired.map((f, i) => f || o.fired[i]),
      ...(o.budgetAt > session.budgetAt ? { budget: o.budget, budgetAt: o.budgetAt } : {}),
    };
  }
  return {
    ...mine,
    seen: [...new Set([...mine.seen, ...other.seen])],
    reels: Math.max(mine.reels, other.reels),
    seconds: Math.max(mine.seconds, other.seconds),
    px: Math.max(mine.px, other.px),
    history,
    session,
  };
}

const RB = {
  CONFIG, DIST_UNITS, TIME_UNITS, dateKey, matchReel, metres, fmt, convert, initState, rollover,
  sessionActive, currentStage, pickStage, onReel, setBudget, restartSession, onTick, week, merge,
};
if (typeof module !== 'undefined') module.exports = RB;

process.env.TZ = 'Asia/Kolkata'; // midnight bugs show up in IST (UTC+5:30)
const test = require('node:test');
const assert = require('node:assert/strict');
const RB = require('./logic.js');

const cfg = { budget: 10, offsets: [0, 5, 10, 20], idleMs: 20 * 60000, stagesOn: true };
const DAY = '2026-12-25';
const T0 = new Date(2026, 11, 25, 20, 0).getTime();

// Count n distinct reels, one second apart.
function scroll(state, n, start = 0, now = T0) {
  let all = [];
  for (let i = 0; i < n; i++) {
    const r = RB.onReel(state, 'r' + (start + i), DAY, now + i * 1000, 900, cfg);
    state = r.state;
    all = all.concat(r.actions.map((a) => ({ ...a, at: start + i + 1 })));
  }
  return { state, actions: all };
}

test('matchReel: reels and reel count, audio and other pages do not', () => {
  assert.equal(RB.matchReel('/reels/abc/'), 'abc');
  assert.equal(RB.matchReel('/reel/abc/'), 'abc');
  assert.equal(RB.matchReel('/reels/audio/123/'), null);
  assert.equal(RB.matchReel('/explore/'), null);
  assert.equal(RB.matchReel('/reels/'), null);
});

test('dateKey is local, not UTC', () => {
  const justAfterMidnightIST = new Date(Date.UTC(2026, 11, 24, 18, 31)); // 00:01 IST on the 25th
  assert.equal(RB.dateKey(justAfterMidnightIST), '2026-12-25');
  assert.equal(RB.dateKey(new Date(2026, 11, 24, 23, 59)), '2026-12-24');
});

test('first reel starts a session; same reel twice counts once', () => {
  let { state, actions } = scroll(RB.initState(DAY), 1);
  assert.deepEqual(actions.map((a) => a.type), ['session']);
  const again = RB.onReel(state, 'r0', DAY, T0 + 5000, 900, cfg);
  assert.equal(again.state.reels, 1);
  assert.deepEqual(again.actions, []);
});

test('default ladder: potato 10, transition 15, voice 20, credits 30, then hide', () => {
  const { actions } = scroll(RB.initState(DAY), 32);
  const stages = actions.filter((a) => a.type === 'stage').map((a) => [a.at, a.n]);
  assert.deepEqual(stages, [[10, 1], [15, 2], [20, 3], [30, 4]]);
  assert.deepEqual(actions.filter((a) => a.type === 'hide').map((a) => a.at), [31, 32]);
});

test('picked budget moves the ladder', () => {
  let { state } = scroll(RB.initState(DAY), 1);
  state = RB.setBudget(state, 15, T0, cfg).state;
  const { actions } = scroll(state, 20, 1);
  assert.deepEqual(actions.filter((a) => a.type === 'stage').map((a) => [a.at, a.n]), [[15, 1], [20, 2]]);
});

test('lowering the budget past several stages fires only the highest', () => {
  let { state } = scroll({ ...RB.initState(DAY) }, 12, 0);
  const r = RB.setBudget(state, 1, T0, cfg); // count 12 >= 1+10 → voice; potato/transition marked
  assert.deepEqual(r.actions, [{ type: 'stage', n: 3 }]);
  assert.deepEqual(r.state.session.fired, [true, true, true, false]);
});

test('STAGES_ON=false counts but never fires', () => {
  let state = RB.initState(DAY);
  const off = { ...cfg, stagesOn: false };
  for (let i = 0; i < 40; i++) {
    const r = RB.onReel(state, 'x' + i, DAY, T0 + i, 900, off);
    state = r.state;
    assert.ok(r.actions.every((a) => a.type === 'session'));
  }
  assert.equal(state.reels, 40);
});

test('a 20+ min gap starts a fresh session (afternoon budget)', () => {
  let { state } = scroll(RB.initState(DAY), 32);
  const later = T0 + 32000 + 21 * 60000;
  const r = RB.onReel(state, 'new', DAY, later, 900, cfg);
  assert.deepEqual(r.actions.map((a) => a.type), ['session']);
  assert.equal(r.state.session.count, 1);
  assert.equal(RB.currentStage(r.state.session), 0);
  assert.equal(r.state.reels, 33); // the day keeps counting
});

test('midnight: today resets, history and session carry over', () => {
  let { state } = scroll(RB.initState('2026-12-24'), 3);
  state = { ...state, date: '2026-12-24', history: { '2026-12-24': { reels: 3, seconds: 60, px: 2700 } } };
  const r = RB.onReel(state, 'r0', DAY, T0, 900, cfg); // r0 seen yesterday, counts again today
  assert.equal(r.state.reels, 1);
  assert.equal(r.state.history['2026-12-24'].reels, 3);
  assert.equal(r.state.history[DAY].reels, 1);
});

test('history keeps 30 days', () => {
  const history = {};
  for (let i = 1; i <= 30; i++) history[`2026-11-${String(i).padStart(2, '0')}`] = { reels: 1, seconds: 1, px: 1 };
  const s = RB.rollover({ ...RB.initState('2026-11-30'), history }, '2026-12-01');
  assert.equal(Object.keys(s.history).length, 30);
  assert.ok(!('2026-11-01' in s.history));
});

test('onTick: counts only while watching, ignores gaps over 2 s', () => {
  let state = scroll(RB.initState(DAY), 1).state;
  let r = RB.onTick(state, T0 + 1000, null, true, true, DAY, cfg.idleMs);
  assert.equal(r.state.seconds, 0); // first tick only sets the anchor
  r = RB.onTick(r.state, T0 + 1500, r.lastTick, true, true, DAY, cfg.idleMs);
  assert.equal(r.state.seconds, 0.5);
  r = RB.onTick(r.state, T0 + 9000, r.lastTick, true, true, DAY, cfg.idleMs);
  assert.equal(r.state.seconds, 0.5); // laptop slept
  r = RB.onTick(r.state, T0 + 9500, r.lastTick, true, false, DAY, cfg.idleMs);
  assert.equal(r.lastTick, null); // tab hidden → anchor dropped
  assert.equal(r.state.session.seconds, 0.5);
});

test('convert picks a unit that fits, falls back to the smallest, rounds', () => {
  assert.deepEqual(RB.convert(6, RB.DIST_UNITS, () => 0), { n: 2, unit: 'floors of a building' });
  assert.deepEqual(RB.convert(1.2, RB.DIST_UNITS), { n: 0.4, unit: 'floors of a building' });
  assert.deepEqual(RB.convert(1000, RB.DIST_UNITS, () => 0.99), { n: 1.2, unit: 'Burj Khalifas' });
  assert.equal(RB.fmt(12.6), 13);
  assert.equal(RB.convert(22, RB.TIME_UNITS, () => 0.99).unit, 'sitcom episode');
});

test('week sums the last 7 days', () => {
  const history = { '2026-12-25': { reels: 5, seconds: 60, px: 0 }, '2026-12-19': { reels: 2, seconds: 30, px: 0 }, '2026-12-18': { reels: 99, seconds: 99, px: 0 } };
  assert.deepEqual(RB.week({ history }, DAY), { reels: 7, seconds: 90 });
});

test('merge keeps the bigger numbers from another tab', () => {
  const a = scroll(RB.initState(DAY), 3).state;
  const b = scroll(RB.initState(DAY), 5, 10).state;
  const m = RB.merge(a, { ...b, session: { ...a.session, count: 9, fired: [true, false, false, false] } });
  assert.equal(m.reels, 5);
  assert.equal(m.seen.length, 8);
  assert.equal(m.history[DAY].reels, 5);
  assert.equal(m.session.count, 9);
  assert.equal(RB.currentStage(m.session), 1);
  assert.equal(RB.merge(a, { ...b, date: '2026-12-24' }), a); // other day: ignore
});

test('restartSession: count back to 0, next reel is #1 with no stages', () => {
  let { state } = scroll(RB.initState(DAY), 32);
  state = RB.restartSession(state, T0 + 40000, cfg);
  assert.equal(RB.currentStage(state.session), 0);
  const r = RB.onReel(state, 'fresh', DAY, T0 + 41000, 900, cfg);
  assert.deepEqual(r.actions, []); // same session, no picker again, no hide
  assert.equal(r.state.session.count, 1);
  assert.equal(r.state.reels, 33);
});

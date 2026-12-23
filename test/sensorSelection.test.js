'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { SensorSelectionAccessory, SELECTION_DEBOUNCE_MS, SELECTION_SETTLE_MS } = require('../dist/sensorSelectionAccessory');
const { Characteristic, Service, HapStatusError, HAPStatus, makeAccessory, makeLog, isCommFailure } = require('./helpers');

const clone = o => JSON.parse(JSON.stringify(o));
const roomiq = () => clone(require('./fixtures/xl824-roomiq-heat.json'));
const sensorsOf = t => t.zones[0].features.find(f => f.name === 'room_iq_sensors').sensors;
const withWeights = (w1, w2) => { const t = roomiq(); const [a, b] = sensorsOf(t); a.weight = w1; b.weight = w2; return t; };

function build({ fail = false, gate, start, accessory = makeAccessory('Hallway Thermostat Sensors') } = {}) {
  const { logs, log } = makeLog();
  const clock = { t: 1_000 };
  const timers = [];
  const polls = { soon: 0 };
  const platform = {
    Service, Characteristic, log, now: () => clock.t,
    schedule: (fn, ms) => { const timer = { fn, ms, cancelled: false, fired: false }; timers.push(timer); return () => { timer.cancelled = true; }; },
    requestPollSoon: () => { polls.soon += 1; },
    api: { hap: { HapStatusError, HAPStatus } },
  };
  const calls = [];
  const nexia = {
    updateActiveSensors: async (zone, sensors) => { calls.push(sensors); if (gate) await gate; if (fail) throw new Error('HTTP 500'); },
  };
  const t = start ?? roomiq();
  const acc = new SensorSelectionAccessory(platform, accessory, nexia, t, t.zones[0]);
  const sw = id => accessory.getServiceById(Service.Switch, `roomiq-${id}`).char(Characteristic.On);
  // Start the timers that are due without waiting for them, to hold a write in flight.
  const fire = () => { for (const timer of timers) if (!timer.cancelled && !timer.fired) { timer.fired = true; timer.fn(); } };
  const settle = async () => {
    for (let i = 0; i < 20; i++) {
      for (const timer of timers) if (!timer.cancelled && !timer.fired) { timer.fired = true; await timer.fn(); }
      await new Promise(r => setImmediate(r));
      if (!timers.some(x => !x.cancelled && !x.fired) && !acc.writesPending()) return;
    }
    throw new Error('never settled');
  };
  const poll = tt => acc.update(tt, tt.zones[0]);
  return { acc, accessory, sw, calls, logs, clock, timers, polls, fire, settle, poll };
}

test('selection: one switch per sensor, built-in included, on when its weight is above 0', () => {
  const h = build();
  assert.equal(h.sw(5001).getter(), true);
  assert.equal(h.sw(5002).getter(), true);
  h.poll(withWeights(0, 1));
  assert.equal(h.sw(5001).value, false);
  assert.equal(h.sw(5002).value, true);
});

test('selection: each switch carries its own ConfiguredName, which the Home app shows (it ignores Name on extra services)', () => {
  const h = build();
  const name = id => h.accessory.getServiceById(Service.Switch, `roomiq-${id}`).char(Characteristic.ConfiguredName).value;
  assert.equal(name(5001), 'Use Hallway Thermostat');
  assert.equal(name(5002), 'Use Bedroom');
});

test('selection: turning one off sends the full list with equal weights, after the pause', async () => {
  const h = build();
  h.sw(5001).setter(false);
  assert.equal(h.calls.length, 0, 'nothing sent before the pause');
  assert.equal(h.timers[0].ms, SELECTION_DEBOUNCE_MS);
  assert.equal(h.sw(5001).getter(), false, 'the Home app shows the change at once');
  await h.settle();
  assert.equal(h.calls.length, 1);
  const body = h.calls[0];
  assert.deepEqual(body.map(s => [s.id, s.weight]), [[5001, 0], [5002, 1]]);
  assert.equal(body[1].name, 'Bedroom', 'other fields are sent back as Nexia gave them');
});

test('selection: two flips inside the pause are one write; flipping back sends nothing', async () => {
  const h = build();
  h.poll(withWeights(1, 0));
  h.sw(5002).setter(true);
  h.sw(5001).setter(false);
  await h.settle();
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.calls[0].map(s => s.weight), [0, 1]);

  const g = build();
  g.sw(5001).setter(false);
  g.sw(5001).setter(true);
  await g.settle();
  assert.equal(g.calls.length, 0);
});

test('selection: the last sensor that is on cannot be turned off', async () => {
  const h = build();
  h.poll(withWeights(0, 1));
  h.sw(5002).setter(false);
  await h.settle();
  assert.equal(h.calls.length, 0);
  assert.equal(h.sw(5002).value, true, 'switch put back on');
  assert.match(h.logs.info.join('\n'), /At least one sensor must stay on/);
});

test('selection: polls that still show the old choice are not shown while Nexia applies it; after that the thermostat wins', async () => {
  const h = build();
  h.sw(5001).setter(false);
  await h.settle();
  h.poll(withWeights(0.5, 0.5)); // not applied yet
  assert.equal(h.sw(5001).value, false, 'no flick back');
  h.poll(withWeights(0, 1));      // applied
  assert.equal(h.sw(5001).value, false);

  const g = build();
  g.sw(5001).setter(false);
  await g.settle();
  g.clock.t += SELECTION_SETTLE_MS + 1;
  g.poll(withWeights(0.5, 0.5));
  assert.equal(g.sw(5001).value, true, 'never applied: show what the thermostat reports');
  assert.equal(g.logs.warn.length, 1);
});

test('selection: a failed write puts the switches back and asks for a fresh poll', async () => {
  const h = build({ fail: true });
  h.sw(5001).setter(false);
  await h.settle();
  assert.equal(h.sw(5001).value, true);
  assert.equal(h.polls.soon, 1);
  assert.match(h.logs.error.join('\n'), /Could not change which sensors are used: HTTP 500/);
});

test('selection: a change still waiting at shutdown is sent', async () => {
  const h = build();
  h.sw(5001).setter(false);
  await h.acc.flushPendingWrites();
  assert.equal(h.calls.length, 1);
});

// ---- Fixes made while reviewing PR #8 ----

const three = () => {
  const t = roomiq();
  const list = sensorsOf(t);
  list.push({ ...list[1], id: 5003, name: 'Office' });
  list.forEach(s => { s.weight = 1 / 3; });
  return t;
};
const weightsSent = body => body.map(s => [s.id, s.weight]);

test('selection: swapping the only sensor works whichever switch HomeKit writes first', async () => {
  const h = build();
  h.poll(withWeights(1, 0));
  h.sw(5001).setter(false); // a "Bedroom only" scene: the off can arrive before the on
  h.sw(5002).setter(true);
  await h.settle();
  assert.equal(h.calls.length, 1);
  assert.deepEqual(weightsSent(h.calls[0]), [[5001, 0], [5002, 1]]);
});

test('selection: a flip made while a change is being sent builds on that change', async () => {
  let release;
  const h = build({ start: three(), gate: new Promise(r => { release = r; }) });
  h.sw(5001).setter(false);
  h.fire(); // the first write is now in flight
  assert.equal(h.sw(5001).getter(), false, 'the switch does not jump back while sending');
  h.sw(5002).setter(false);
  release();
  await h.settle();
  assert.equal(h.calls.length, 2);
  assert.deepEqual(weightsSent(h.calls[1]), [[5001, 0], [5002, 0], [5003, 1]]);
});

test('selection: a failed change also drops the flips queued behind it', async () => {
  let release;
  const h = build({ start: three(), fail: true, gate: new Promise(r => { release = r; }) });
  h.sw(5001).setter(false);
  h.fire();
  h.sw(5002).setter(false);
  release();
  await h.settle();
  assert.equal(h.calls.length, 1);
  assert.deepEqual([h.sw(5001).value, h.sw(5002).value, h.sw(5003).value], [true, true, true]);
});

test('selection: a flip still waiting behind a change in flight is sent at shutdown', async () => {
  let release;
  const h = build({ start: three(), gate: new Promise(r => { release = r; }) });
  h.sw(5001).setter(false);
  h.fire();
  h.sw(5002).setter(false);
  const flushed = h.acc.flushPendingWrites();
  release();
  await flushed;
  assert.equal(h.calls.length, 2);
});

test('selection: a sensor the thermostat no longer lists reads off and is never written', async () => {
  const h = build();
  const gone = roomiq();
  sensorsOf(gone).pop();
  sensorsOf(gone)[0].weight = 1;
  h.poll(gone);
  assert.equal(h.sw(5002).getter(), false);
  h.sw(5002).setter(true);
  h.sw(5001).setter(false); // would leave no real sensor on
  await h.settle();
  assert.equal(h.calls.length, 0);
  assert.equal(h.sw(5001).value, true);
});

test('selection: a removed sensor\'s switch is kept through brief gaps, then removed', () => {
  const h = build();
  const gone = roomiq();
  sensorsOf(gone).pop();
  const has = () => h.accessory.getServiceById(Service.Switch, 'roomiq-5002') !== undefined;
  h.poll(gone);
  h.clock.t += 6 * 60_000; h.poll(gone);
  assert.ok(has(), 'two polls are not enough');
  h.poll(gone);
  assert.ok(!has());
});

test('selection: a switch restored from the cache for a sensor that is gone is still handled', () => {
  const first = build();
  const gone = roomiq();
  sensorsOf(gone).pop();
  const again = build({ start: gone, accessory: first.accessory });
  assert.equal(again.sw(5002).getter(), false);
  for (let i = 0; i < 3; i++) { again.poll(gone); again.clock.t += 3 * 60_000; }
  assert.equal(again.accessory.getServiceById(Service.Switch, 'roomiq-5002'), undefined);
});

test('selection: unknown weights are No Response, never Off, and nothing is written', async () => {
  const unknown = roomiq();
  sensorsOf(unknown).forEach(s => { delete s.weight; });
  const h = build({ start: unknown });
  assert.throws(() => h.sw(5001).getter(), isCommFailure);
  assert.throws(() => h.sw(5001).setter(false), isCommFailure);
  await h.settle();
  assert.equal(h.calls.length, 0);

  const half = roomiq();
  delete sensorsOf(half)[1].weight;
  const g = build();
  g.poll(half);
  assert.equal(g.sw(5002).getter(), true, 'a partial report keeps the last known choice');
});

// ---- Fixes made after the review of the combined branch ----

for (const [label, mangle] of [
  ['an empty list', () => []],
  ['a null entry', list => [...list, null]],
  ['an entry with no id', list => [...list, { name: 'mystery', weight: 0.5 }]],
  ['a chosen sensor missing', list => list.slice(0, 1)],
]) {
  test(`selection: ${label} at send time refuses the write and keeps working`, async () => {
    const h = build();
    h.sw(5001).setter(false);
    const odd = roomiq();
    const feature = odd.zones[0].features.find(f => f.name === 'room_iq_sensors');
    feature.sensors = mangle(feature.sensors);
    h.poll(odd);
    await h.settle();
    assert.equal(h.calls.length, 0);
    assert.equal(h.acc.writesPending(), false);
    await h.acc.flushPendingWrites();
  });
}

test('selection: undoing a change before it shows up is not confirmed by an older poll', async () => {
  const h = build({ start: three() });
  const weights = (a, b, c) => { const t = three(); sensorsOf(t).forEach((s, i) => { s.weight = [a, b, c][i]; }); return t; };
  h.poll(weights(0.5, 0.5, 0));
  h.sw(5002).setter(false); await h.settle(); // A only, accepted
  h.sw(5002).setter(true); await h.settle();  // back to A and B, accepted
  h.poll(weights(0.5, 0.5, 0));               // older than both
  h.poll(weights(1, 0, 0));                   // the first change lands
  assert.equal(h.sw(5002).value, true, 'still showing the latest choice');
});

test('selection: every weight 0 is unknown, not every switch Off', () => {
  const zero = roomiq();
  sensorsOf(zero).forEach(s => { s.weight = 0; });
  const h = build({ start: zero });
  assert.throws(() => h.sw(5001).getter(), isCommFailure);
});

test('selection: a sensor renamed in Nexia renames its switch, but not one renamed in the Home app', () => {
  const h = build();
  const name = (id, c) => h.accessory.getServiceById(Service.Switch, `roomiq-${id}`).char(c).value;
  h.accessory.getServiceById(Service.Switch, 'roomiq-5001').setCharacteristic(Characteristic.ConfiguredName, 'My hall');
  const t = roomiq();
  sensorsOf(t).forEach(s => { s.name = `New ${s.id}`; });
  h.poll(t);
  assert.equal(name(5002, Characteristic.Name), 'Use New 5002');
  assert.equal(name(5002, Characteristic.ConfiguredName), 'Use New 5002');
  assert.equal(name(5001, Characteristic.ConfiguredName), 'My hall');
});

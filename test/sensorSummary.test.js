'use strict';
// The debug sensor summary (issue #10): what it says, what it must never say, and that it cannot disturb a poll.
const test = require('node:test');
const assert = require('node:assert/strict');
const { summarizeSensors } = require('../dist/nexia/sensorSummary');
const { NexiaClient } = require('../dist/nexia/client');
const { TraneNexiaPlatform } = require('../dist/platform');
const { Characteristic, Service, HapStatusError, HAPStatus, makeAccessory, makeLog } = require('./helpers');

const clone = o => JSON.parse(JSON.stringify(o));
const roomiq = () => clone(require('./fixtures/xl824-roomiq-heat.json'));
const ux360 = () => clone(require('./fixtures/ux360-zoned-cool.json'));
const allFixtures = () => [roomiq(), ux360(), clone(require('./fixtures/xl824-cool.json'))];

test('says what the payload holds about sensors', () => {
  const lines = summarizeSensors({ id: 777, roomIqEnabled: true, items: [roomiq()] });
  assert.ok(lines.every(l => l.startsWith('[debug] sensors: ')));
  assert.equal(lines[0], '[debug] sensors: house room_iq_enabled=true items=1');
  assert.equal(lines[1], '[debug] sensors: item 1 type=xl824 zones=1 features=[advanced_info] otherSensorKeys=[]');
  assert.equal(lines[2], '[debug] sensors: item 1 zone 1 features=[thermostat(set_cool_setpoint), thermostat_mode(update_thermostat_mode), '
    + 'room_iq_sensors(request_current_state, update_active_sensors)] otherSensorKeys=[]');
  assert.match(lines[3], /zone 1 sensor 1 type=thermostat has_online=false connected=absent temperature_valid=true weighted=true fields=\[id, name, /);
  assert.match(lines[4], /zone 1 sensor 2 type=930 has_online=true connected=true temperature_valid=true weighted=true fields=\[.*battery_level.*\]$/);
  assert.equal(lines.length, 5);
});

test('covers thermostats without zones, grouped items, thermostat-level sensors and other sensor keys', () => {
  const [zoneFeature] = roomiq().zones[0].features.filter(f => f.name === 'room_iq_sensors');
  const bare = { type: 'xxl_thermostat', features: [zoneFeature], generic_input_sensors: [{}, {}] };
  const group = { type: 'group', _links: { child: [{ data: ux360() }, { data: { type: 'sensor_thing' } }] } };
  const lines = summarizeSensors({ id: 1, items: [bare, group] }).join('\n');
  assert.match(lines, /house room_iq_enabled=absent items=2/);
  assert.match(lines, /item 1 type=xxl_thermostat zones=absent .*otherSensorKeys=\[generic_input_sensors:2\]/);
  assert.match(lines, /item 1 sensor 2 type=930 has_online=true/);
  assert.match(lines, /item 2 type=group zones=absent/);
  assert.match(lines, /item 2\.1 type=ux360 zones=2/);
  assert.match(lines, /item 2\.1 zone 2 features=\[thermostat, thermostat_mode\]/);
  assert.match(lines, /item 2\.2 type=sensor_thing/);
});

test('no name, id, serial number, reading or link from a fixture ever appears', () => {
  const items = allFixtures();
  items[0].zones[0].generic_input_sensors = [{ name: 'Crawlspace', serial_number: 'TEST-SERIAL-9', href: 'https://example.invalid/x' }];
  const text = summarizeSensors({ id: 777, roomIqEnabled: true, items: [...items, { type: 'group', _links: { child: items.map(data => ({ data })) } }] }).join('\n');

  const secrets = new Set();
  const collect = (node, key) => {
    if (Array.isArray(node)) return node.forEach(v => collect(v, key));
    if (node && typeof node === 'object') return Object.entries(node).forEach(([k, v]) => collect(v, k));
    // Names of features and settings types are vendor identifiers and are meant to be printed.
    if (['id', 'serial_number', 'href', 'temperature', 'humidity', 'battery_level', 'indoor_humidity', 'outdoor_temperature'].includes(key)) secrets.add(String(node));
    if (key === 'name' && /[A-Z ]/.test(String(node))) secrets.add(String(node));
  };
  items.forEach(i => collect(i));
  assert.ok(secrets.has('Bedroom') && secrets.has('TEST-SERIAL-2') && secrets.has('5002'), 'the collector found the values it should');
  // Readings are small numbers that would also match a position, so compare whole tokens with the numbering removed.
  const stripped = text.replace(/(item|zone|sensor) [\d.]+/g, '$1').replace(/(items|zones)=\d+/g, '$1').replace(/:\d+(?=[,\]])/g, '');
  for (const secret of secrets) {
    const whole = new RegExp(`(^|[^A-Za-z0-9_])${secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^A-Za-z0-9_])`, 'm');
    assert.doesNotMatch(stripped, whole, secret);
  }
  assert.doesNotMatch(text, /TEST-|https?:|example\.invalid|Bedroom|Hallway|Living|Upstairs|Crawlspace/);
});

test('a string that is not a short plain token is printed as ?', () => {
  const long = 'a'.repeat(41);
  const items = [{
    type: 'Bob Smith',
    features: [{ name: 'https://example.invalid/a', actions: { 'do this now': {} } }, { name: 'room_iq_sensors', sensors: [{ type: long, has_online: 'yes', 'Kitchen north': 1, weight: 0 }] }],
    'My sensor': 'secret value',
  }];
  const text = summarizeSensors({ id: 1, roomIqEnabled: 'maybe', items }).join('\n');
  assert.doesNotMatch(text, /Bob|Smith|example|do this|maybe|yes|Kitchen|My sensor|secret value|aaaa/);
  assert.match(text, /room_iq_enabled=\?/);
  assert.match(text, /type=\? has_online=\? connected=absent temperature_valid=absent weighted=false fields=\[type, has_online, \?, weight\]/);
});

test('tolerates any shape', () => {
  const odd = [null, 1, 'x', [], {}, { zones: 'no', features: {} }, { zones: [null, 3, { features: [null, 7, { name: 'room_iq_sensors', sensors: 'no' }] }] },
    { features: [{ name: 'room_iq_sensors', sensors: [null, 4] }] }, { type: 'group', _links: { child: 'no' } }, { type: 'group', _links: { child: [null, {}] } }];
  assert.doesNotThrow(() => summarizeSensors({ id: 1, items: odd }));
  assert.doesNotThrow(() => summarizeSensors({ id: 1, items: null }));
  const nest = n => (n ? { type: 'group', _links: { child: [{ data: nest(n - 1) }] } } : {});
  assert.ok(summarizeSensors({ id: 1, items: [nest(50)] }).length < 10, 'the walk into groups is bounded');
});

test('getHouse carries room_iq_enabled through', async () => {
  const original = global.fetch;
  global.fetch = async () => new Response(JSON.stringify({ result: { room_iq_enabled: false, _links: { child: [{ data: { items: [] } }] } } }));
  try {
    const house = await new NexiaClient({ brand: 'trane', mobileId: 'm', apiKey: 'k', houseId: '777' }).getHouse();
    assert.equal(house.roomIqEnabled, false);
  } finally {
    global.fetch = original;
  }
});

function buildPlatform(config, house) {
  const { logs, log } = makeLog();
  const api = {
    hap: { Service, Characteristic, HapStatusError, HAPStatus, uuid: { generate: s => `uuid(${s})` } },
    on() {},
    platformAccessory: function (name, uuid) { return makeAccessory(name, uuid); },
    registerPlatformAccessories() {},
    unregisterPlatformAccessories() {},
  };
  const platform = new TraneNexiaPlatform(log, { brand: 'trane', mobileId: 'm', apiKey: 'k', ...config }, api);
  platform.nexia = { options: { mobileId: 'm', apiKey: 'k' }, baseUrl: 'http://127.0.0.1/', getHouse: async () => house() };
  const summary = () => logs.info.filter(l => l.startsWith('[debug] sensors:'));
  return { platform, logs, summary };
}

test('logged at info level once per start, and only with the debug option', async () => {
  const house = () => ({ id: 777, roomIqEnabled: true, items: [roomiq()] });

  const off = buildPlatform({}, house);
  await off.platform.pollOnce();
  assert.equal(off.summary().length, 0);

  let answers = 0;
  const on = buildPlatform({ debug: true }, () => (answers++ === 0 ? { id: 777, items: [] } : house()));
  await on.platform.pollOnce();
  assert.equal(on.summary().length, 0, 'an empty answer does not use up the one summary');
  await on.platform.pollOnce();
  await on.platform.pollOnce();
  assert.equal(on.summary().length, 5);
});

test('a summary that fails does not fail the poll', async () => {
  const h = buildPlatform({ debug: true }, () => ({ id: 777, items: [roomiq()], get roomIqEnabled() { throw new Error('boom'); } }));
  await h.platform.pollOnce();
  assert.equal(h.logs.error.length, 0);
  assert.equal(h.logs.warn.filter(l => /could not summarize/.test(l)).length, 1);
  assert.ok(h.platform.accessories.length > 0);
});

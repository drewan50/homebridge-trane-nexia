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

const houseOf = (items, extra = {}) => ({
  id: 777,
  items,
  result: { id: 777, name: 'Maple Street House', room_iq_enabled: true, _links: { child: [{ href: 'https://example.invalid/mobile/houses/777/devices', data: { items } }] }, ...extra },
});

test('says what the payload holds about sensors', () => {
  const lines = summarizeSensors(houseOf([roomiq()]), true);
  assert.ok(lines.every(l => l.startsWith('[debug] sensors: ')));
  assert.equal(lines[0], '[debug] sensors: house room_iq_enabled=true items=1 keys=[id, name, room_iq_enabled, _links]');
  assert.equal(lines[1], '[debug] sensors: house child 1 items=1 types=[xl824]');
  assert.equal(lines[2], '[debug] sensors: plugin remoteSensors=on accepted=1');
  assert.match(lines[3], /item 1 type=xl824 zones=1 keys=\[_note, id, name, type, .*features:1, zones:1\]$/);
  assert.equal(lines[4], '[debug] sensors: item 1 feature advanced_info keys=[name, items:3] actions=[]');
  const text = lines.join('\n');
  assert.match(text, /zone 1 keys=\[id, type, name, current_zone_mode, temperature, heating_setpoint, cooling_setpoint, features:3\]/);
  assert.match(text, /zone 1 feature room_iq_sensors keys=\[name, sensors:2, should_show, actions\] actions=\[request_current_state, update_active_sensors\]/);
  assert.match(text, /zone 1 sensor 1 id_ok=true type=thermostat icon=room_iq_onboard has_online=false connected=absent temperature_valid=true weighted=true fields=\[id, name, /);
  assert.match(text, /zone 1 sensor 2 id_ok=true type=930 icon=room_iq_wireless has_online=true connected=true .*battery_level/);
});

test('shows why the plugin would not add a sensor, and what sits outside the first child entry', () => {
  const t = roomiq();
  const sensors = t.zones[0].features.find(f => f.name === 'room_iq_sensors').sensors;
  sensors[1].id = 'abc';
  const house = houseOf([t]);
  house.result._links.child.push({ data: { items: [{ type: 'remote_sensor' }, { type: 'xl1050' }] } }, { data: [{ type: '940' }] }, {});
  const text = summarizeSensors(house, false).join('\n');
  assert.match(text, /plugin remoteSensors=off accepted=0/);
  assert.match(text, /sensor 2 id_ok=false type=930/);
  assert.match(text, /house child 2 items=2 types=\[remote_sensor, xl1050\]/);
  assert.match(text, /house child 3 items=1 types=\[940\]/);
  assert.match(text, /house child 4 items=absent types=\[\]/);
});

test('covers thermostats without zones, grouped items, thermostat-level sensors and unexpected keys', () => {
  const [zoneFeature] = roomiq().zones[0].features.filter(f => f.name === 'room_iq_sensors');
  const bare = { type: 'xxl_thermostat', features: [zoneFeature], generic_input_sensors: [{}, {}], wireless_accessories: [{}] };
  const group = { type: 'group', _links: { child: [{ data: ux360() }, { data: { type: 'sensor_thing' } }] } };
  const lines = summarizeSensors(houseOf([bare, group]), true).join('\n');
  assert.match(lines, /item 1 type=xxl_thermostat zones=absent keys=\[type, features:1, generic_input_sensors:2, wireless_accessories:1\]/);
  assert.match(lines, /item 1 sensor 2 id_ok=true type=930/);
  assert.match(lines, /item 2 type=group zones=absent/);
  assert.match(lines, /item 2\.1 type=ux360 zones=2/);
  assert.match(lines, /item 2\.1 zone 2 feature thermostat_mode keys=\[name, value\]/);
  assert.match(lines, /item 2\.2 type=sensor_thing/);
});

test('objects keyed by a name, serial number or id do not print their keys', () => {
  const keyed = { Bedroom: 1, 'Kitchen north': 2, 'TEST-SERIAL-7': 3, 5002: 4, sensor_12345678: 5, '2441F9AB': 6 };
  const items = [{
    type: 'xxl_thermostat',
    ...keyed,
    zones: [{ ...keyed, features: [{ name: 'room_iq_sensors', ...keyed, actions: keyed, sensors: [{ id: 1, ...keyed }] }] }],
    by_name: { den: 1 },
  }];
  const text = summarizeSensors(houseOf(items, keyed), true).join('\n');
  assert.doesNotMatch(text, /Bedroom|Kitchen|SERIAL|5002|12345678|2441F9AB|den\b/);
  assert.match(text, /by_name/);
});

test('no name, id, serial number, reading or link from a fixture ever appears', () => {
  const items = allFixtures();
  items[0].zones[0].generic_input_sensors = [{ name: 'Crawlspace', serial_number: 'TEST-SERIAL-9', href: 'https://example.invalid/x' }];
  const text = summarizeSensors(houseOf([...items, { type: 'group', _links: { child: items.map(data => ({ data })) } }]), true).join('\n');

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
  const stripped = text.replace(/(item|zone|sensor) [\d.]+/g, '$1').replace(/(items|zones|accepted)=\d+/g, '$1').replace(/child \d+/g, 'child').replace(/:\d+(?=[,\]])/g, '');
  for (const secret of secrets) {
    const whole = new RegExp(`(^|[^A-Za-z0-9_])${secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^A-Za-z0-9_])`, 'm');
    assert.doesNotMatch(stripped, whole, secret);
  }
  assert.doesNotMatch(text, /TEST-|https?:|example\.invalid|Bedroom|Hallway|Living|Upstairs|Crawlspace|Maple/);
});

test('a value that is not a plain vendor identifier is printed as ?', () => {
  const long = 'a'.repeat(41);
  const items = [{
    type: 'Bob Smith',
    features: [{ name: 'https://example.invalid/a', actions: { 'do this now': {} } },
      { name: 'room_iq_sensors', sensors: [{ type: long, icon: { name: 'Den Icon' }, has_online: 'yes', weight: 0 }, { type: '123456', id: 1 }] }],
    'My sensor': 'secret value',
  }];
  const text = summarizeSensors(houseOf(items, { room_iq_enabled: 'maybe' }), true).join('\n');
  assert.doesNotMatch(text, /Bob|Smith|example|do this|maybe|yes|Den Icon|My sensor|secret value|aaaa|123456/);
  assert.match(text, /room_iq_enabled=\?/);
  assert.match(text, /id_ok=false type=\? icon=\? has_online=\? connected=absent temperature_valid=absent weighted=false fields=\[type, icon, has_online, weight\]/);
});

test('tolerates any shape', () => {
  const odd = [null, 1, 'x', [], {}, { zones: 'no', features: {} }, { zones: [null, 3, { features: [null, 7, { name: 'room_iq_sensors', sensors: 'no' }] }] },
    { features: [{ name: 'room_iq_sensors', sensors: [null, 4] }] }, { type: 'group', _links: { child: 'no' } }, { type: 'group', _links: { child: [null, {}] } }];
  assert.doesNotThrow(() => summarizeSensors({ id: 1, items: odd, result: { _links: { child: [null, { data: 3 }] } } }, true));
  assert.doesNotThrow(() => summarizeSensors({ id: 1, items: null, result: 'x' }, true));
  const nest = n => (n ? { type: 'group', _links: { child: [{ data: nest(n - 1) }] } } : {});
  assert.ok(summarizeSensors({ id: 1, items: [nest(50)] }, true).length < 10, 'the walk into groups is bounded');
});

test('getHouse carries the result object through for the summary', async () => {
  const original = global.fetch;
  global.fetch = async () => new Response(JSON.stringify({ result: { room_iq_enabled: false, _links: { child: [{ data: { items: [] } }] } } }));
  try {
    const house = await new NexiaClient({ brand: 'trane', mobileId: 'm', apiKey: 'k', houseId: '777' }).getHouse();
    assert.equal(house.result.room_iq_enabled, false);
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
  const house = () => houseOf([roomiq()]);

  const off = buildPlatform({}, house);
  await off.platform.pollOnce();
  assert.equal(off.summary().length, 0);

  let answers = 0;
  const on = buildPlatform({ debug: true }, () => (answers++ === 0 ? { id: 777, items: [] } : house()));
  await on.platform.pollOnce();
  assert.equal(on.summary().length, 0, 'an empty answer does not use up the one summary');
  await on.platform.pollOnce();
  await on.platform.pollOnce();
  assert.equal(on.summary().length, summarizeSensors(house(), true).length);
});

test('a summary that fails does not fail the poll', async () => {
  const h = buildPlatform({ debug: true }, () => ({ id: 777, items: [roomiq()], get result() { throw new Error('boom'); } }));
  await h.platform.pollOnce();
  assert.equal(h.logs.error.length, 0);
  assert.equal(h.logs.warn.filter(l => /could not summarize/.test(l)).length, 1);
  assert.ok(h.platform.accessories.length > 0);
});

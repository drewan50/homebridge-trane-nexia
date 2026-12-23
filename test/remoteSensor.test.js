'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { zoneRoomIqSensors, thermostatRemoteSensors, parseRoomIqSensor } = require('../dist/nexia/roomIq');
const { RemoteSensorAccessory } = require('../dist/remoteSensorAccessory');
const { Characteristic, Service, HapStatusError, HAPStatus, isCommFailure, makeAccessory, makeLog } = require('./helpers');

const clone = o => JSON.parse(JSON.stringify(o));
const roomiq = () => clone(require('./fixtures/xl824-roomiq-heat.json'));
const sensorsOf = t => t.zones[0].features.find(f => f.name === 'room_iq_sensors').sensors;

test('roomiq: parses the real payload shape, built-in and wireless', () => {
  const [builtIn, bedroom] = zoneRoomIqSensors(roomiq().zones[0]);
  assert.equal(builtIn.builtIn, true);
  assert.equal(builtIn.wireless, false);
  assert.equal(builtIn.connected, undefined, 'built-in reports has_online: false');
  assert.equal(builtIn.batteryLevel, undefined);
  assert.deepEqual(
    { id: bedroom.id, name: bedroom.name, builtIn: bedroom.builtIn, temperature: bedroom.temperature, humidity: bedroom.humidity,
      connected: bedroom.connected, batteryLevel: bedroom.batteryLevel, batteryLow: bedroom.batteryLow, weight: bedroom.weight },
    { id: 5002, name: 'Bedroom', builtIn: false, temperature: 69, humidity: 43, connected: true, batteryLevel: 59, batteryLow: false, weight: 0.5 });
});

test('roomiq: the built-in sensor is not exposed, and a sensor listed in two zones appears once', () => {
  const t = roomiq();
  t.zones.push({ ...clone(t.zones[0]), id: 2002, name: 'Upstairs' });
  const list = thermostatRemoteSensors(t);
  assert.deepEqual(list.map(x => [x.sensor.id, x.zone.id]), [[5002, 2001]]);
});

test('roomiq: no feature, odd shapes and invalid readings never become numbers', () => {
  assert.deepEqual(zoneRoomIqSensors({ features: [] }), []);
  assert.deepEqual(zoneRoomIqSensors({ features: [{ name: 'room_iq_sensors', sensors: 'nope' }] }), []);
  assert.equal(parseRoomIqSensor(null), undefined);
  assert.equal(parseRoomIqSensor({ name: 'no id' }), undefined);
  const s = parseRoomIqSensor({ id: 9, temperature: 70, temperature_valid: false, humidity: 140, has_battery: true, battery_valid: false, battery_level: 50 });
  assert.equal(s.temperature, null);
  assert.equal(s.humidity, null);
  assert.equal(s.batteryLevel, undefined);
  assert.equal(s.name, 'Sensor 9');
});

function build(t = roomiq()) {
  const { log } = makeLog();
  const platform = { Service, Characteristic, log, api: { hap: { HapStatusError, HAPStatus } } };
  const accessory = makeAccessory('Bedroom');
  const { zone, sensor } = thermostatRemoteSensors(t)[0];
  const acc = new RemoteSensorAccessory(platform, accessory, t, zone, sensor);
  const svc = s => accessory.services.get(s);
  return { acc, accessory, svc, temp: () => svc(Service.TemperatureSensor).char(Characteristic.CurrentTemperature) };
}

test('accessory: temperature in Celsius, humidity, battery and status from the real payload', () => {
  const h = build();
  assert.equal(h.temp().getter(), 20.6); // 69 F
  assert.equal(h.temp().warned, false);
  assert.equal(h.svc(Service.HumiditySensor).char(Characteristic.CurrentRelativeHumidity).getter(), 43);
  const bat = h.svc(Service.Battery);
  assert.equal(bat.char(Characteristic.BatteryLevel).value, 59);
  assert.equal(bat.char(Characteristic.StatusLowBattery).value, 0);
  assert.equal(bat.char(Characteristic.ChargingState).value, 2);
  assert.equal(h.svc(Service.TemperatureSensor).char(Characteristic.StatusActive).value, true);
});

test('accessory: an invalid reading keeps the last good value; none ever seen is No Response', () => {
  const h = build();
  const t2 = roomiq();
  Object.assign(sensorsOf(t2)[1], { temperature_valid: false, temperature: 0, connected: false, battery_low: true });
  const { zone, sensor } = thermostatRemoteSensors(t2)[0];
  h.acc.update(t2, zone, sensor);
  assert.equal(h.temp().getter(), 20.6);
  assert.equal(h.svc(Service.TemperatureSensor).char(Characteristic.StatusActive).value, false);
  assert.equal(h.svc(Service.Battery).char(Characteristic.StatusLowBattery).value, 1);

  const t3 = roomiq();
  Object.assign(sensorsOf(t3)[1], { temperature_valid: false, humidity_valid: false, has_battery: false });
  const fresh = build(t3);
  assert.throws(() => fresh.temp().getter(), isCommFailure);
  assert.equal(fresh.svc(Service.HumiditySensor), undefined, 'no humidity service without a reading');
  assert.equal(fresh.svc(Service.Battery), undefined);
});

test('accessory: a Celsius thermostat is not converted', () => {
  const t = roomiq();
  t.zones[0].features.find(f => f.name === 'thermostat').scale = 'c';
  sensorsOf(t)[1].temperature = 21.5;
  assert.equal(build(t).temp().getter(), 21.5);
});

test('accessory: a cached humidity service with no valid reading is No Response, not the old value', () => {
  const first = build();
  const t = roomiq();
  sensorsOf(t)[1].humidity_valid = false;
  const { log } = makeLog();
  const platform = { Service, Characteristic, log, api: { hap: { HapStatusError, HAPStatus } } };
  const { zone, sensor } = thermostatRemoteSensors(t)[0];
  new RemoteSensorAccessory(platform, first.accessory, t, zone, sensor); // a restart with the cached accessory
  assert.throws(() => first.svc(Service.HumiditySensor).char(Characteristic.CurrentRelativeHumidity).getter(), isCommFailure);
});

// ---- Fixes made after the review of the combined branch ----

test('roomiq: a zone\'s own hardwired sensor (XL1050 types 940 and wired) is not a remote sensor', () => {
  const t = roomiq();
  const [builtIn] = sensorsOf(t);
  t.zones = ['940', 'wired'].map((type, i) => {
    const zone = clone(t.zones[0]);
    zone.id = 3000 + i;
    zone.features.find(f => f.name === 'room_iq_sensors').sensors = [{ ...builtIn, id: 7000 + i, type, name: 'Zone sensor' }];
    return zone;
  });
  assert.deepEqual(thermostatRemoteSensors(t), []);
});

test('roomiq: a disconnected sensor\'s reading is not taken as current', () => {
  const t = roomiq();
  sensorsOf(t)[1].connected = false;
  const s = thermostatRemoteSensors(t)[0].sensor;
  assert.equal(s.temperature, null);
  assert.equal(s.humidity, null);
});

test('accessory: a cached battery service with no valid reading is No Response, not the old level', () => {
  const first = build();
  const t = roomiq();
  sensorsOf(t)[1].battery_valid = false;
  const { log } = makeLog();
  const platform = { Service, Characteristic, log, api: { hap: { HapStatusError, HAPStatus } } };
  const { zone, sensor } = thermostatRemoteSensors(t)[0];
  new RemoteSensorAccessory(platform, first.accessory, t, zone, sensor);
  assert.throws(() => first.svc(Service.Battery).char(Characteristic.BatteryLevel).getter(), isCommFailure);
  assert.throws(() => first.svc(Service.Battery).char(Characteristic.StatusLowBattery).getter(), isCommFailure);
});

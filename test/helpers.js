'use strict';
// Minimal stand-ins for Homebridge's Service/Characteristic/PlatformAccessory API, so the compiled
// plugin can be exercised without importing homebridge (2.x is ESM-only; tests run on every Node major).

const mk = (name, statics = {}) => Object.assign(function () {}, { displayName: name }, statics);

const Characteristic = {
  Manufacturer: mk('Manufacturer'), Model: mk('Model'), SerialNumber: mk('SerialNumber'),
  FirmwareRevision: mk('FirmwareRevision'), Name: mk('Name'), ConfiguredName: mk('ConfiguredName'),
  CurrentHeatingCoolingState: mk('CurrentHeatingCoolingState', { OFF: 0, HEAT: 1, COOL: 2 }),
  TargetHeatingCoolingState: mk('TargetHeatingCoolingState', { OFF: 0, HEAT: 1, COOL: 2, AUTO: 3 }),
  CurrentTemperature: mk('CurrentTemperature'), TargetTemperature: mk('TargetTemperature'),
  TemperatureDisplayUnits: mk('TemperatureDisplayUnits', { CELSIUS: 0, FAHRENHEIT: 1 }),
  CurrentRelativeHumidity: mk('CurrentRelativeHumidity'),
  On: mk('On'), StatusActive: mk('StatusActive'), BatteryLevel: mk('BatteryLevel'),
  StatusLowBattery: mk('StatusLowBattery', { BATTERY_LEVEL_NORMAL: 0, BATTERY_LEVEL_LOW: 1 }),
  ChargingState: mk('ChargingState', { NOT_CHARGING: 0, CHARGING: 1, NOT_CHARGEABLE: 2 }),
};
const Service = {
  AccessoryInformation: mk('AccessoryInformation'), Thermostat: mk('Thermostat'), TemperatureSensor: mk('TemperatureSensor'), Switch: mk('Switch'),
  HumiditySensor: mk('HumiditySensor'), Battery: mk('Battery'),
};

class HapStatusError extends Error {
  constructor(status) { super(`HAP status ${status}`); this.hapStatus = status; }
}
const HAPStatus = { SERVICE_COMMUNICATION_FAILURE: -70402 };
const isCommFailure = e => e instanceof HapStatusError && e.hapStatus === HAPStatus.SERVICE_COMMUNICATION_FAILURE;

// HAP starts these at fixed defaults regardless of the thermostat; setProps warns when the current value is outside the new range.
const HAP_DEFAULTS = new Map([[Characteristic.TargetTemperature, 10], [Characteristic.CurrentTemperature, 0]]);

class FakeService {
  constructor() { this.chars = new Map(); this.updates = []; }
  char(c) {
    if (!this.chars.has(c)) {
      const ch = { value: HAP_DEFAULTS.get(c), warned: false };
      ch.onGet = fn => { ch.getter = fn; return ch; };
      ch.onSet = fn => { ch.setter = fn; return ch; };
      ch.setProps = p => {
        ch.props = p;
        if (typeof ch.value === 'number' && ((p.minValue !== undefined && ch.value < p.minValue) || (p.maxValue !== undefined && ch.value > p.maxValue))) ch.warned = true;
        return ch;
      };
      this.chars.set(c, ch);
    }
    return this.chars.get(c);
  }
  testCharacteristic(c) { return this.chars.has(c); }
  addOptionalCharacteristic(c) { this.char(c); }
  setCharacteristic(c, v) { this.char(c).value = v; return this; }
  getCharacteristic(c) { return this.char(c); }
  updateCharacteristic(c, v) { this.char(c).value = v; this.updates.push([c, v]); return this; }
}

function makeAccessory(displayName = 'accessory', UUID = 'uuid') {
  const services = new Map();
  const subServices = new Map(); // `${type.displayName}:${subtype}` -> service, for services added with a subtype
  return {
    displayName, UUID, context: {}, services, subServices,
    getService: s => services.get(s),
    getServiceById: (s, sub) => subServices.get(`${s.displayName}:${sub}`),
    removeService: svc => { for (const m of [services, subServices]) for (const [k, v] of m) if (v === svc) m.delete(k); },
    addService: (s, name, sub) => {
      const svc = new FakeService();
      if (sub !== undefined) subServices.set(`${s.displayName}:${sub}`, svc); else services.set(s, svc);
      return svc;
    },
  };
}

function makeLog() {
  const logs = { info: [], warn: [], error: [], debug: [] };
  const log = Object.fromEntries(Object.keys(logs).map(k => [k, (...a) => logs[k].push(a.join(' '))]));
  return { logs, log };
}

module.exports = { Characteristic, Service, HapStatusError, HAPStatus, isCommFailure, FakeService, makeAccessory, makeLog };

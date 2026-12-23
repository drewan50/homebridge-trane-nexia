// RoomIQ remote sensors, contributed by Greg Fiumara (@gfiumara), PR #7.
import type { PlatformAccessory, Service } from 'homebridge';
import type { Thermostat, Zone } from './nexia/types';
import type { RoomIqSensor } from './nexia/roomIq';
import { resolveScale } from './nexia/zoneState';
import type { TraneNexiaPlatform } from './platform';

const fToC = (f: number): number => Math.round(((f - 32) * (5 / 9)) * 10) / 10;

/** A RoomIQ remote sensor: a Temperature Sensor, plus a Humidity Sensor and a Battery service when the sensor
 *  reports them. Read-only. A reading Nexia marks invalid keeps the last good value; with none ever seen the
 *  Home app shows "No Response", never a made-up number. */
export class RemoteSensorAccessory {
  private readonly temperatureService: Service;
  private humidityService: Service | undefined;
  private batteryService: Service | undefined;
  private sensor: RoomIqSensor;
  private scale: 'f' | 'c';
  private lastTempC: number | undefined;
  private lastHumidity: number | undefined;
  private lastBatteryLevel: number | undefined;
  private lastBatteryLow: boolean | undefined;

  constructor(
    private readonly platform: TraneNexiaPlatform,
    private readonly accessory: PlatformAccessory,
    thermostat: Thermostat,
    zone: Zone,
    sensor: RoomIqSensor,
  ) {
    this.sensor = sensor;
    this.scale = resolveScale(thermostat, zone) ?? 'f';
    const { Service, Characteristic } = this.platform;

    const info = accessory.getService(Service.AccessoryInformation) || accessory.addService(Service.AccessoryInformation);
    info
      .setCharacteristic(Characteristic.Manufacturer, thermostat.manufacturer || 'Trane')
      .setCharacteristic(Characteristic.Model, 'RoomIQ Sensor')
      .setCharacteristic(Characteristic.SerialNumber, `roomiq-${sensor.id}`);

    this.temperatureService = accessory.getService(Service.TemperatureSensor) || accessory.addService(Service.TemperatureSensor);
    this.temperatureService.setCharacteristic(Characteristic.Name, sensor.name);
    const temperature = this.temperatureService.getCharacteristic(Characteristic.CurrentTemperature);
    if (typeof temperature.value === 'number') temperature.value = Math.min(60, Math.max(-50, temperature.value));
    temperature
      .setProps({ minValue: -50, maxValue: 60, minStep: 0.1 })
      .onGet(() => this.currentTempC());

    // A humidity service restored from the cache must answer even if this poll has no valid reading.
    const cachedHumidity = accessory.getService(Service.HumiditySensor);
    if (cachedHumidity) this.wireHumidity(cachedHumidity);

    const cachedBattery = accessory.getService(Service.Battery);
    if (cachedBattery) this.wireBattery(cachedBattery);

    this.apply();
  }

  update(thermostat: Thermostat, zone: Zone, sensor: RoomIqSensor): void {
    this.sensor = sensor;
    this.scale = resolveScale(thermostat, zone) ?? this.scale;
    this.apply();
  }

  private tempC(): number | null {
    const t = this.sensor.temperature;
    if (t === null) return null;
    return this.scale === 'f' ? fToC(t) : Math.round(t * 10) / 10;
  }

  private apply(): void {
    const { Service, Characteristic } = this.platform;
    const c = this.tempC();
    if (c !== null) {
      this.lastTempC = c;
      this.temperatureService.updateCharacteristic(Characteristic.CurrentTemperature, c);
    }
    if (this.sensor.connected !== undefined) {
      this.temperatureService.updateCharacteristic(Characteristic.StatusActive, this.sensor.connected);
    }

    // Services are added the first time the sensor reports the reading, and kept after that (removing a
    // service would change the accessory under the user's automations).
    if (this.sensor.humidity !== null) {
      this.lastHumidity = this.sensor.humidity;
      const service = this.humidityService ?? this.wireHumidity(this.accessory.addService(Service.HumiditySensor));
      service.updateCharacteristic(Characteristic.CurrentRelativeHumidity, this.sensor.humidity);
    }

    if (this.sensor.batteryLevel !== undefined || this.sensor.batteryLow !== undefined) {
      const service = this.batteryService ?? this.wireBattery(this.accessory.addService(Service.Battery));
      if (this.sensor.batteryLevel !== undefined) {
        this.lastBatteryLevel = this.sensor.batteryLevel;
        service.updateCharacteristic(Characteristic.BatteryLevel, this.sensor.batteryLevel);
      }
      if (this.sensor.batteryLow !== undefined) {
        const low = this.lowStatus(this.sensor.batteryLow);
        this.lastBatteryLow = this.sensor.batteryLow;
        service.updateCharacteristic(Characteristic.StatusLowBattery, low);
        this.temperatureService.updateCharacteristic(Characteristic.StatusLowBattery, low);
      }
    }
  }

  private wireHumidity(service: Service): Service {
    const { Characteristic } = this.platform;
    service.setCharacteristic(Characteristic.Name, `${this.sensor.name} Humidity`);
    service.getCharacteristic(Characteristic.CurrentRelativeHumidity).onGet(() => this.currentHumidity());
    this.humidityService = service;
    return service;
  }

  private lowStatus(low: boolean): number {
    const { StatusLowBattery } = this.platform.Characteristic;
    return low ? StatusLowBattery.BATTERY_LEVEL_LOW : StatusLowBattery.BATTERY_LEVEL_NORMAL;
  }

  private wireBattery(service: Service): Service {
    const { Characteristic } = this.platform;
    service.setCharacteristic(Characteristic.ChargingState, Characteristic.ChargingState.NOT_CHARGEABLE);
    service.getCharacteristic(Characteristic.BatteryLevel).onGet(() => this.lastBatteryLevel ?? this.noResponse());
    service.getCharacteristic(Characteristic.StatusLowBattery)
      .onGet(() => this.lowStatus(this.lastBatteryLow ?? this.noResponse()));
    this.batteryService = service;
    return service;
  }

  private noResponse(): never {
    const { HapStatusError, HAPStatus } = this.platform.api.hap;
    throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
  }

  private currentTempC(): number {
    const c = this.tempC() ?? this.lastTempC;
    if (c === undefined) this.noResponse();
    return c;
  }

  private currentHumidity(): number {
    const h = this.sensor.humidity ?? this.lastHumidity;
    if (h === undefined) this.noResponse();
    return h;
  }
}

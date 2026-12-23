// Contributed by Greg Fiumara (@gfiumara), PR #7.
// RoomIQ remote sensors, read from a zone's `room_iq_sensors` feature. Pure functions, no Homebridge imports.
//
// Real XL824 payload (sanitized, 2026-12-04): the feature holds `sensors[]`, one entry per sensor, including the
// thermostat's own built-in sensor (`type: "thermostat"`) next to the wireless ones (`type: "930"`). Fields seen:
// id, name, type, serial_number, weight, temperature, temperature_valid, humidity, humidity_valid, has_online,
// connected (only when has_online), has_battery, battery_level, battery_low, battery_valid (only when has_battery).
// `weight > 0` means the sensor counts toward the zone temperature; this module only reads it.
import type { Thermostat, Zone } from './types';
import { finiteOrNull } from './zoneState';

export interface RoomIqSensor {
  id: number;
  name: string;
  type: string;
  builtIn: boolean;
  /** A separate wireless sensor. Only those report `has_online: true`; the thermostat's own sensor and a zone's
   *  hardwired one (types "940" and "wired" on zoned XL1050 systems) report false. */
  wireless: boolean;
  /** In the thermostat's own scale, or null when Nexia says the reading is not valid. */
  temperature: number | null;
  /** 0-100, or null when the sensor has none or it is not valid. */
  humidity: number | null;
  /** undefined when the sensor does not report connectivity (the built-in sensor). */
  connected: boolean | undefined;
  /** undefined when the sensor has no battery or the reading is not valid. */
  batteryLevel: number | undefined;
  batteryLow: boolean | undefined;
  /** Share of the zone average; 0 = not included. undefined when not reported. */
  weight: number | undefined;
}

function bool(v: unknown): boolean | undefined {
  return typeof v === 'boolean' ? v : undefined;
}

export function parseRoomIqSensor(raw: unknown): RoomIqSensor | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const s = raw as Record<string, unknown>;
  const id = finiteOrNull(s.id);
  if (id === null) return undefined;
  const type = typeof s.type === 'string' ? s.type : '';
  const name = typeof s.name === 'string' && s.name.trim() ? s.name.trim() : `Sensor ${id}`;
  const connected = s.has_online === false ? undefined : bool(s.connected);
  // A `_valid` flag that is explicitly false means "don't trust the number"; a missing flag is taken as valid.
  // A disconnected sensor's numbers are whatever it last sent, so they are not taken as current either.
  const stale = connected === false;
  const temperature = stale || s.temperature_valid === false ? null : finiteOrNull(s.temperature);
  const rawHumidity = stale || s.humidity_valid === false ? null : finiteOrNull(s.humidity);
  const humidity = rawHumidity !== null && rawHumidity >= 0 && rawHumidity <= 100 ? rawHumidity : null;
  const hasBattery = s.has_battery === true;
  const batteryValid = hasBattery && s.battery_valid !== false;
  const level = batteryValid ? finiteOrNull(s.battery_level) : null;
  return {
    id,
    name,
    type,
    builtIn: type.toLowerCase() === 'thermostat',
    wireless: s.has_online === true,
    temperature,
    humidity,
    connected,
    batteryLevel: level !== null ? Math.min(100, Math.max(0, Math.round(level))) : undefined,
    batteryLow: batteryValid ? bool(s.battery_low) : undefined,
    weight: finiteOrNull(s.weight) ?? undefined,
  };
}

export function zoneRoomIqSensors(zone: Zone): RoomIqSensor[] {
  const feature = zone.features?.find(f => f?.name === 'room_iq_sensors');
  const list = feature?.sensors;
  if (!Array.isArray(list)) return [];
  return list.map(parseRoomIqSensor).filter((s): s is RoomIqSensor => s !== undefined);
}

/** Every remote sensor on a thermostat, each once (a sensor can be listed under more than one zone), with the
 *  zone it was first found in. The thermostat's own and hardwired zone sensors are left out: their readings are
 *  already part of the thermostat tiles. */
export function thermostatRemoteSensors(thermostat: Thermostat): Array<{ zone: Zone; sensor: RoomIqSensor }> {
  const seen = new Set<number>();
  const out: Array<{ zone: Zone; sensor: RoomIqSensor }> = [];
  for (const zone of thermostat.zones ?? []) {
    for (const sensor of zoneRoomIqSensors(zone)) {
      if (!sensor.wireless || seen.has(sensor.id)) continue;
      seen.add(sensor.id);
      out.push({ zone, sensor });
    }
  }
  return out;
}

// What a house payload says about sensors, as lines a user can paste into a public issue (debug option only).
// Pure functions, no Homebridge imports.
//
// Allowlist only: flags, counts, and the vendor's own type / feature / action / key names. Never a name, id, serial
// number, reading or URL, so every value taken from the payload goes through `token`, `flag` or a count. Items and
// sensors are numbered by position. The payload is read as `unknown`: this has to describe shapes we have not seen.
import type { House } from './types';
import { finiteOrNull } from './zoneState';

const PREFIX = '[debug] sensors:';
/** Longer than any vendor identifier seen so far, shorter than a URL or a sentence. */
const PLAIN_TOKEN = /^[A-Za-z0-9_.-]{1,40}$/;
/** A group inside a group is already unexpected; this only stops a runaway walk. */
const MAX_GROUP_DEPTH = 3;

type Obj = Record<string, unknown>;

function obj(v: unknown): Obj {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {};
}

function list(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function token(v: unknown): string {
  if (v === undefined || v === null) return 'absent';
  return typeof v === 'string' && PLAIN_TOKEN.test(v) ? v : '?';
}

function flag(v: unknown): string {
  if (v === undefined || v === null) return 'absent';
  return typeof v === 'boolean' ? String(v) : '?';
}

function names(values: unknown[]): string {
  return `[${values.map(token).join(', ')}]`;
}

/** `name(action, action)` for every feature. */
function describeFeatures(holder: Obj): string {
  const described = list(holder.features).map(raw => {
    const feature = obj(raw);
    const actions = Object.keys(obj(feature.actions));
    return token(feature.name) + (actions.length ? `(${actions.map(token).join(', ')})` : '');
  });
  return `[${described.join(', ')}]`;
}

/** Keys with "sensor" in their name, on the object and on its features, with how many entries each holds.
 *  The `room_iq_sensors.sensors` lists are left out: they are described sensor by sensor. */
function otherSensorKeys(holder: Obj): string {
  const found: string[] = [];
  const scan = (target: Obj, owner: string, skip?: string): void => {
    for (const [key, value] of Object.entries(target)) {
      if (!/sensor/i.test(key) || key === skip) continue;
      const size = Array.isArray(value) ? value.length : value && typeof value === 'object' ? Object.keys(value).length : '-';
      found.push(`${owner}${token(key)}:${size}`);
    }
  };
  scan(holder, '');
  for (const raw of list(holder.features)) {
    const feature = obj(raw);
    scan(feature, `${token(feature.name)}.`, feature.name === 'room_iq_sensors' ? 'sensors' : undefined);
  }
  return `[${found.join(', ')}]`;
}

/** One line for each entry of each `room_iq_sensors` list on a thermostat or a zone. */
function sensorLines(holder: Obj, where: string): string[] {
  const sensors = list(holder.features)
    .map(obj)
    .filter(f => f.name === 'room_iq_sensors')
    .flatMap(f => list(f.sensors));
  return sensors.map((raw, i) => {
    const s = obj(raw);
    const weight = finiteOrNull(s.weight);
    return [
      `${PREFIX} ${where} sensor ${i + 1}`,
      `type=${token(s.type)}`,
      `has_online=${flag(s.has_online)}`,
      `connected=${flag(s.connected)}`,
      `temperature_valid=${flag(s.temperature_valid)}`,
      `weighted=${weight === null ? '?' : String(weight > 0)}`,
      `fields=${names(Object.keys(s))}`,
    ].join(' ');
  });
}

/** The items inside a `group` item: `_links.child[].data`, as the reference implementation reads them. */
function groupedItems(item: Obj): unknown[] {
  return list(obj(item._links).child).map(c => obj(c).data);
}

function itemLines(raw: unknown, position: string, depth: number): string[] {
  const item = obj(raw);
  const where = `item ${position}`;
  const zones = list(item.zones);
  const lines = [
    `${PREFIX} ${where} type=${token(item.type)} zones=${Array.isArray(item.zones) ? zones.length : 'absent'} `
      + `features=${describeFeatures(item)} otherSensorKeys=${otherSensorKeys(item)}`,
    ...sensorLines(item, where),
  ];
  zones.forEach((rawZone, i) => {
    const zone = obj(rawZone);
    const zoneWhere = `${where} zone ${i + 1}`;
    lines.push(`${PREFIX} ${zoneWhere} features=${describeFeatures(zone)} otherSensorKeys=${otherSensorKeys(zone)}`);
    lines.push(...sensorLines(zone, zoneWhere));
  });
  if (depth < MAX_GROUP_DEPTH) {
    groupedItems(item).forEach((child, i) => lines.push(...itemLines(child, `${position}.${i + 1}`, depth + 1)));
  }
  return lines;
}

export function summarizeSensors(house: House): string[] {
  const items = list(house.items);
  return [
    `${PREFIX} house room_iq_enabled=${flag(house.roomIqEnabled)} items=${items.length}`,
    ...items.flatMap((item, i) => itemLines(item, String(i + 1), 0)),
  ];
}

// What a house payload says about sensors, as lines a user can paste into a public issue (debug option only).
// Pure functions, no Homebridge imports.
//
// Allowlist only: flags, counts, key names, and the vendor's own type / feature / action / icon names. Never another
// value: no name, id, serial number, reading or link. Items, zones and sensors are numbered by position. Only the
// keys of the house, item, zone, feature and sensor objects are listed; other objects are never opened, because one
// could be keyed by a name or an id. The payload is read as `unknown`: this has to describe shapes we have not seen.
import { parseRoomIqSensor, thermostatRemoteSensors } from './roomIq';
import type { House, Thermostat } from './types';
import { finiteOrNull } from './zoneState';

const PREFIX = '[debug] sensors:';
/** Keys and feature / action / icon names: lowercase snake_case, as every one seen so far. Stricter than `TYPE`
 *  because anything could be a key: a capital, space or hyphen suggests a name or serial number, 4 digits an id. */
const NAME = /^(?!.*\d{4})_?[a-z][a-z0-9_]{0,39}$/;
/** Types may be numbers ("930") or model names ("xl1050"), so only a longer digit run is refused. */
const TYPE = /^(?!.*\d{5})[A-Za-z0-9_.-]{1,40}$/;
/** A group inside a group is already unexpected; this only stops a runaway walk. */
const MAX_GROUP_DEPTH = 3;
/** Far more keys than any payload object has; keeps an unexpected one from flooding the log. */
const MAX_LISTED = 80;

type Obj = Record<string, unknown>;

function obj(v: unknown): Obj {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {};
}

function list(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function filtered(v: unknown, pattern: RegExp): string {
  if (v === undefined || v === null) return 'absent';
  return typeof v === 'string' && pattern.test(v) ? v : '?';
}

const nameOf = (v: unknown): string => filtered(v, NAME);
const typeOf = (v: unknown): string => filtered(v, TYPE);

function flag(v: unknown): string {
  if (v === undefined || v === null) return 'absent';
  return typeof v === 'boolean' ? String(v) : '?';
}

function bracket(entries: string[]): string {
  const more = entries.length - MAX_LISTED;
  return `[${entries.slice(0, MAX_LISTED).join(', ')}${more > 0 ? `, +${more} more` : ''}]`;
}

/** Every key of an object, with the length of those that hold an array. */
function keys(target: Obj): string {
  return bracket(Object.entries(target).map(([key, value]) => nameOf(key) + (Array.isArray(value) ? `:${value.length}` : '')));
}

/** One line for each feature of a thermostat or zone, then one for each entry of its `room_iq_sensors` lists. */
function featureLines(holder: Obj, where: string): string[] {
  const features = list(holder.features).map(obj);
  const lines = features.map(f =>
    `${PREFIX} ${where} feature ${nameOf(f.name)} keys=${keys(f)} actions=${bracket(Object.keys(obj(f.actions)).map(nameOf))}`);
  const sensors = features.filter(f => f.name === 'room_iq_sensors').flatMap(f => list(f.sensors));
  sensors.forEach((raw, i) => {
    const s = obj(raw);
    const weight = finiteOrNull(s.weight);
    lines.push([
      `${PREFIX} ${where} sensor ${i + 1}`,
      // The plugin drops an entry it cannot parse, which in practice means one without a numeric id.
      `id_ok=${parseRoomIqSensor(raw) !== undefined}`,
      `type=${typeOf(s.type)}`,
      `icon=${nameOf(obj(s.icon).name)}`,
      `has_online=${flag(s.has_online)}`,
      `connected=${flag(s.connected)}`,
      `temperature_valid=${flag(s.temperature_valid)}`,
      `weighted=${weight === null ? '?' : String(weight > 0)}`,
      `fields=${keys(s)}`,
    ].join(' '));
  });
  return lines;
}

/** The items inside a `group` item: `_links.child[].data`, as the reference implementation reads them. */
function groupedItems(item: Obj): unknown[] {
  return list(obj(item._links).child).map(c => obj(c).data);
}

function itemLines(raw: unknown, position: string, depth: number): string[] {
  const item = obj(raw);
  const where = `item ${position}`;
  const zones = Array.isArray(item.zones) ? item.zones : undefined;
  const lines = [
    `${PREFIX} ${where} type=${typeOf(item.type)} zones=${zones ? zones.length : 'absent'} keys=${keys(item)}`,
    ...featureLines(item, where),
  ];
  (zones ?? []).forEach((rawZone, i) => {
    const zone = obj(rawZone);
    const zoneWhere = `${where} zone ${i + 1}`;
    lines.push(`${PREFIX} ${zoneWhere} keys=${keys(zone)}`, ...featureLines(zone, zoneWhere));
  });
  if (depth < MAX_GROUP_DEPTH) {
    groupedItems(item).forEach((child, i) => lines.push(...itemLines(child, `${position}.${i + 1}`, depth + 1)));
  }
  return lines;
}

/** The plugin reads only the first of the house's `_links.child[]` entries; this shows what each one holds. */
function childLines(result: Obj): string[] {
  return list(obj(result._links).child).map((raw, i) => {
    const data = obj(raw).data;
    // Items sit under `data.items`, or `data` is the list itself (both are read by the reference implementation).
    const items = Array.isArray(data) ? data : obj(data).items;
    const types = Array.isArray(items) ? bracket(items.map(item => typeOf(obj(item).type))) : '[]';
    return `${PREFIX} house child ${i + 1} items=${Array.isArray(items) ? items.length : 'absent'} types=${types}`;
  });
}

/** How many sensors the plugin would turn into accessories, by the same function it uses to do so. */
function acceptedSensors(items: unknown[]): string {
  try {
    return String(items.reduce<number>((n, item) => n + thermostatRemoteSensors(item as Thermostat).length, 0));
  } catch {
    return '?'; // a shape the accessory code cannot walk either
  }
}

export function summarizeSensors(house: House, remoteSensors: boolean): string[] {
  const items = list(house.items);
  const result = obj(house.result);
  return [
    `${PREFIX} house room_iq_enabled=${flag(result.room_iq_enabled)} items=${items.length} keys=${keys(result)}`,
    ...childLines(result),
    `${PREFIX} plugin remoteSensors=${remoteSensors ? 'on' : 'off'} accepted=${acceptedSensors(items)}`,
    ...items.flatMap((item, i) => itemLines(item, String(i + 1), 0)),
  ];
}

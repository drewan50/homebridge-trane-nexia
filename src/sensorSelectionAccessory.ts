// RoomIQ sensor selection, contributed by Greg Fiumara (@gfiumara), PR #8.
import type { CharacteristicValue, PlatformAccessory, Service } from 'homebridge';
import type { NexiaClient } from './nexia/client';
import type { Thermostat, Zone } from './nexia/types';
import { zoneRoomIqSensors } from './nexia/roomIq';
import { finiteOrNull } from './nexia/zoneState';
import { STALE_AFTER_MS, STALE_AFTER_POLLS } from './settings';
import type { TraneNexiaPlatform } from './platform';

/** Switch flips are collected this long before one change is sent, so setting a scene that flips two switches
 *  (or a person tapping two in a row) is one write to the thermostat, not two with a half-applied state between. */
export const SELECTION_DEBOUNCE_MS = 5_000;
/** After a change is accepted, Nexia applies it asynchronously (the reference waits up to 40 s). Polls that still
 *  show the old selection during this window are not shown, so the switches don't flick back and forth. */
export const SELECTION_SETTLE_MS = 90_000;

const sameSet = (a: Set<number>, b: Set<number>): boolean => a.size === b.size && [...a].every(x => b.has(x));
const describe = (ids: Set<number>, names: Map<number, string>): string => [...ids].map(id => names.get(id) ?? String(id)).join(', ') || 'none';

/** One accessory per zone with RoomIQ sensors: a Switch per sensor (the thermostat's built-in one included), on when
 *  that sensor counts toward the zone temperature. A change sends the whole list with equal weights to
 *  `update_active_sensors`, as the Nexia app does. At least one sensor always stays on; that is checked when the
 *  change is sent, not on each flip, because a scene's "off" can arrive before its "on". Until Nexia has said which
 *  sensors are used, the switches show "No Response" rather than Off. */
export class SensorSelectionAccessory {
  private zone: Zone;
  private readonly switches = new Map<number, Service>();
  private readonly names = new Map<number, string>();
  private present = new Set<number>(); // sensors in the last list Nexia sent
  private readonly missing = new Map<number, { since: number; polls: number }>(); // switches whose sensor is not in it
  private confirmed: Set<number> | undefined; // what the thermostat last said it uses; undefined = never said
  private desired: Set<number> | undefined; // flipped in the Home app, not sent yet
  private inFlight: Set<number> | undefined; // being sent now
  private sent: Promise<void> | undefined; // settles when that send does
  // Accepted, not yet seen in a poll. `overlapped`: sent while an earlier change was unconfirmed, so a poll that
  // happens to match may be older than both and confirms nothing until the settle window is over.
  private expected: { ids: Set<number>; until: number; overlapped: boolean } | undefined;
  private cancelSend: (() => void) | undefined;
  private warnedNotApplied = false;
  private warnedUnknown = false;

  constructor(
    private readonly platform: TraneNexiaPlatform,
    private readonly accessory: PlatformAccessory,
    private readonly nexia: NexiaClient,
    thermostat: Thermostat,
    zone: Zone,
  ) {
    this.zone = zone;
    const { Service, Characteristic } = this.platform;
    const info = accessory.getService(Service.AccessoryInformation) || accessory.addService(Service.AccessoryInformation);
    info
      .setCharacteristic(Characteristic.Manufacturer, String(thermostat.manufacturer || 'Trane'))
      .setCharacteristic(Characteristic.Model, 'RoomIQ Sensor Selection')
      .setCharacteristic(Characteristic.SerialNumber, `roomiq-select-${thermostat.id}-${zone.id}`);
    // Switches restored from the cache are wired up even if their sensor is no longer reported.
    const cached: unknown = accessory.context.sensorIds;
    for (const id of Array.isArray(cached) ? (cached as number[]) : []) {
      const svc = accessory.getServiceById(Service.Switch, `roomiq-${id}`);
      if (svc) this.wire(id, svc);
    }
    this.readZone(zone);
  }

  update(_thermostat: Thermostat, zone: Zone): void {
    this.zone = zone;
    this.readZone(zone);
  }

  /** A change still waiting at shutdown is sent instead of being lost, after the one in flight if there is one. */
  flushPendingWrites(): Promise<void> {
    const current = this.sent ?? Promise.resolve();
    return this.desired ? current.then(() => this.send()) : current;
  }

  writesPending(): boolean {
    return this.desired !== undefined || this.inFlight !== undefined;
  }

  private label(): string {
    return this.accessory.displayName;
  }

  /** The selection the switches should show: unsent, else being sent, else accepted and not yet applied, else the thermostat's. */
  private shown(): Set<number> | undefined {
    return this.desired ?? this.inFlight ?? this.expected?.ids ?? this.confirmed;
  }

  private noResponse(): never {
    const { HapStatusError, HAPStatus } = this.platform.api.hap;
    throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
  }

  private wire(id: number, svc: Service): void {
    svc.getCharacteristic(this.platform.Characteristic.On)
      .onGet(() => {
        const shown = this.shown() ?? this.noResponse();
        return this.present.has(id) && shown.has(id);
      })
      .onSet(v => this.flip(id, v));
    this.switches.set(id, svc);
  }

  private addSwitch(id: number, name: string): void {
    const { Service, Characteristic } = this.platform;
    const subtype = `roomiq-${id}`;
    const svc = this.accessory.getServiceById(Service.Switch, subtype) || this.accessory.addService(Service.Switch, `Use ${name}`, subtype);
    svc.setCharacteristic(Characteristic.Name, `Use ${name}`);
    // The Home app (iOS 16+) ignores Name on the second and later services of an accessory and shows the accessory's
    // name on each switch instead. ConfiguredName is what it reads. Set only when first added, so a rename made in
    // the Home app (which writes ConfiguredName and is kept in Homebridge's accessory cache) survives restarts.
    if (!svc.testCharacteristic(Characteristic.ConfiguredName)) {
      svc.addOptionalCharacteristic(Characteristic.ConfiguredName);
      svc.setCharacteristic(Characteristic.ConfiguredName, `Use ${name}`);
    }
    this.wire(id, svc);
  }

  private readZone(zone: Zone): void {
    const sensors = zoneRoomIqSensors(zone);
    // No list at all says nothing about any sensor: keep what we knew.
    if (sensors.length) {
      this.present = new Set(sensors.map(s => s.id));
      for (const s of sensors) {
        this.names.set(s.id, s.name);
        const svc = this.switches.get(s.id);
        if (!svc) this.addSwitch(s.id, s.name);
        else this.rename(svc, s.name);
      }
      this.removeGoneSwitches();
      // Only a complete report says what is selected: a sensor without a weight must not be shown as Off.
      // The thermostat always uses at least one sensor, so all zeros is not a real selection either.
      if (sensors.every(s => s.weight !== undefined)) {
        const used = sensors.filter(s => (s.weight ?? 0) > 0).map(s => s.id);
        this.confirmed = used.length ? new Set(used) : undefined;
      }
      this.accessory.context.sensorIds = [...this.switches.keys()];
    }
    if (!this.confirmed && !this.warnedUnknown) {
      this.warnedUnknown = true;
      this.platform.log.warn(`[${this.label()}] Nexia has not said which sensors are used, so the switches show "No Response" until it does.`);
    }

    if (this.expected) {
      if ([...this.expected.ids].some(id => !this.present.has(id))) {
        this.expected = undefined; // one of the chosen sensors is gone: only the thermostat's answer means anything now
      } else if (this.confirmed && sameSet(this.confirmed, this.expected.ids)
          && (!this.expected.overlapped || this.platform.now() >= this.expected.until)) {
        this.expected = undefined;
        this.warnedNotApplied = false;
      } else if (this.platform.now() >= this.expected.until) {
        if (!this.warnedNotApplied) {
          this.platform.log.warn(`[${this.label()}] Nexia accepted the change to use ${describe(this.expected.ids, this.names)}, but the thermostat still uses ${describe(this.confirmed ?? new Set(), this.names)}. Showing what the thermostat reports.`);
          this.warnedNotApplied = true;
        }
        this.expected = undefined;
      }
    }
    if (!this.writesPending()) this.push();
  }

  /** A sensor missing from several reads over several minutes is gone, and its switch with it. */
  private removeGoneSwitches(): void {
    const now = this.platform.now();
    for (const [id, svc] of this.switches) {
      if (this.present.has(id)) {
        this.missing.delete(id);
        continue;
      }
      const m = this.missing.get(id) ?? { since: now, polls: 0 };
      m.polls += 1;
      this.missing.set(id, m);
      if (m.polls >= STALE_AFTER_POLLS && now - m.since >= STALE_AFTER_MS) {
        this.platform.log.info(`[${this.label()}] Removing the switch for ${this.names.get(id) ?? `sensor ${id}`}, which Nexia no longer reports.`);
        this.accessory.removeService(svc);
        this.switches.delete(id);
        this.missing.delete(id);
      }
    }
  }

  /** Follows a rename made in Nexia, unless the switch was renamed in the Home app. */
  private rename(svc: Service, name: string): void {
    const { Characteristic } = this.platform;
    const next = `Use ${name}`;
    const previous = svc.getCharacteristic(Characteristic.Name).value;
    if (previous === next) return;
    if (svc.getCharacteristic(Characteristic.ConfiguredName).value === previous) svc.updateCharacteristic(Characteristic.ConfiguredName, next);
    svc.updateCharacteristic(Characteristic.Name, next);
  }

  private push(): void {
    const shown = this.shown();
    if (!shown) return;
    for (const [id, svc] of this.switches) {
      svc.updateCharacteristic(this.platform.Characteristic.On, this.present.has(id) && shown.has(id));
    }
  }

  private flip(id: number, value: CharacteristicValue): void {
    const shown = this.shown() ?? this.noResponse(); // without it there is no knowing what else would be switched off
    if (value && !this.present.has(id)) {
      this.platform.log.info(`[${this.label()}] ${this.names.get(id) ?? `Sensor ${id}`} is not reported by the thermostat, so it cannot be used.`);
      this.platform.schedule(() => this.push(), 100);
      return;
    }
    const next = new Set([...shown].filter(x => this.present.has(x)));
    if (value) next.add(id); else next.delete(id);
    this.desired = next;
    this.scheduleSend();
  }

  private scheduleSend(): void {
    this.cancelSend?.();
    this.cancelSend = this.platform.schedule(() => { void this.send(); }, SELECTION_DEBOUNCE_MS);
  }

  private send(): Promise<void> {
    this.cancelSend?.();
    this.cancelSend = undefined;
    // While one change is in flight the next waits; it is scheduled again when that one finishes.
    if (!this.desired || this.inFlight) return Promise.resolve();
    const want = new Set([...this.desired].filter(id => this.present.has(id)));
    this.desired = undefined;
    const base = this.expected?.ids ?? this.confirmed;
    if (want.size === 0 || (base && sameSet(want, base))) {
      if (want.size === 0) this.platform.log.info(`[${this.label()}] At least one sensor must stay on; leaving the selection as it was.`);
      this.push();
      return Promise.resolve();
    }
    this.inFlight = want;
    this.sent = this.write(want);
    return this.sent;
  }

  /** The zone's list with the new weights. Throws rather than send anything that is not exactly the chosen
   *  selection over a list we fully understand. */
  private weightedList(want: Set<number>): unknown[] {
    const feature = this.zone.features?.find(f => f?.name === 'room_iq_sensors');
    const raw: unknown[] = Array.isArray(feature?.sensors) ? feature.sensors : [];
    const ids = raw.map(s => (s && typeof s === 'object' ? finiteOrNull((s as Record<string, unknown>).id) : null));
    if (ids.includes(null) || [...want].some(id => !ids.includes(id))) {
      throw new Error("Nexia's latest sensor list is incomplete, so nothing was sent");
    }
    const weight = 1 / want.size;
    return raw.map((s, i) => ({ ...(s as Record<string, unknown>), weight: want.has(ids[i] as number) ? weight : 0 }));
  }

  private async write(want: Set<number>): Promise<void> {
    const overlapped = this.expected !== undefined;
    try {
      await this.nexia.updateActiveSensors(this.zone, this.weightedList(want));
      this.expected = { ids: want, until: this.platform.now() + SELECTION_SETTLE_MS, overlapped };
      this.warnedNotApplied = false;
      this.platform.log.info(`[${this.label()}] Asked the thermostat to use: ${describe(want, this.names)}.`);
    } catch (e) {
      this.platform.log.error(`[${this.label()}] Could not change which sensors are used: ${(e as Error).message}`);
      // Flips made meanwhile were built on the change that failed: drop them too and show the thermostat again.
      this.desired = undefined;
      this.cancelSend?.();
      this.platform.requestPollSoon();
    } finally {
      this.inFlight = undefined;
      if (this.desired) this.scheduleSend();
      else this.push();
    }
  }
}

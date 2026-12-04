import type { CharacteristicValue, PlatformAccessory, Service } from 'homebridge';
import type { NexiaClient } from './nexia/client';
import type { Thermostat, Zone } from './nexia/types';
import { zoneRoomIqSensors } from './nexia/roomIq';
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
 *  `update_active_sensors`, as the Nexia app does. At least one sensor always stays on. */
export class SensorSelectionAccessory {
  private zone: Zone;
  private readonly switches = new Map<number, Service>();
  private readonly names = new Map<number, string>();
  private confirmed = new Set<number>(); // what the last poll says the thermostat uses
  private desired: Set<number> | undefined; // flipped in the Home app, not sent yet
  private expected: { ids: Set<number>; until: number } | undefined; // sent and accepted, not yet seen in a poll
  private cancelSend: (() => void) | undefined;
  private sending = false;
  private warnedNotApplied = false;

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
    this.readZone(zone);
  }

  update(_thermostat: Thermostat, zone: Zone): void {
    this.zone = zone;
    this.readZone(zone);
  }

  /** A change still waiting out its pause at shutdown is sent now instead of being lost. */
  flushPendingWrites(): Promise<void> {
    if (!this.desired) return Promise.resolve();
    this.cancelSend?.();
    return this.send();
  }

  writesPending(): boolean {
    return this.desired !== undefined || this.sending;
  }

  private label(): string {
    return this.accessory.displayName;
  }

  /** What the switches should show: an unsent change, else a sent one Nexia hasn't applied yet, else the thermostat. */
  private shown(): Set<number> {
    return this.desired ?? this.expected?.ids ?? this.confirmed;
  }

  private readZone(zone: Zone): void {
    const sensors = zoneRoomIqSensors(zone);
    const { Service, Characteristic } = this.platform;
    for (const s of sensors) {
      this.names.set(s.id, s.name);
      if (this.switches.has(s.id)) continue;
      const subtype = `roomiq-${s.id}`;
      const svc = this.accessory.getServiceById(Service.Switch, subtype) || this.accessory.addService(Service.Switch, `Use ${s.name}`, subtype);
      svc.setCharacteristic(Characteristic.Name, `Use ${s.name}`);
      // The Home app (iOS 16+) ignores Name on the second and later services of an accessory and shows the accessory's
      // name on each switch instead. ConfiguredName is what it reads. Set only when first added, so a rename made in
      // the Home app (which writes ConfiguredName and is kept in Homebridge's accessory cache) survives restarts.
      if (!svc.testCharacteristic(Characteristic.ConfiguredName)) {
        svc.addOptionalCharacteristic(Characteristic.ConfiguredName);
        svc.setCharacteristic(Characteristic.ConfiguredName, `Use ${s.name}`);
      }
      svc.getCharacteristic(Characteristic.On)
        .onGet(() => this.shown().has(s.id))
        .onSet(v => this.flip(s.id, v));
      this.switches.set(s.id, svc);
    }
    // A sensor whose weight is not reported is left out of "confirmed"; with none reported at all we keep what we had.
    const withWeight = sensors.filter(s => s.weight !== undefined);
    if (withWeight.length) this.confirmed = new Set(withWeight.filter(s => (s.weight ?? 0) > 0).map(s => s.id));

    if (this.expected) {
      if (sameSet(this.confirmed, this.expected.ids)) {
        this.expected = undefined;
        this.warnedNotApplied = false;
      } else if (this.platform.now() >= this.expected.until) {
        if (!this.warnedNotApplied) {
          this.platform.log.warn(`[${this.label()}] Nexia accepted the change to use ${describe(this.expected.ids, this.names)}, but the thermostat still uses ${describe(this.confirmed, this.names)}. Showing what the thermostat reports.`);
          this.warnedNotApplied = true;
        }
        this.expected = undefined;
      }
    }
    if (!this.desired && !this.sending) this.push();
  }

  private push(): void {
    const shown = this.shown();
    for (const [id, svc] of this.switches) svc.updateCharacteristic(this.platform.Characteristic.On, shown.has(id));
  }

  private flip(id: number, value: CharacteristicValue): void {
    const next = new Set(this.shown());
    if (value) next.add(id); else next.delete(id);
    if (next.size === 0) {
      // The thermostat needs at least one sensor. Answer HomeKit, then put the switch back on.
      this.platform.log.info(`[${this.label()}] At least one sensor must stay on; keeping ${this.names.get(id) ?? id}.`);
      this.platform.schedule(() => this.push(), 100);
      return;
    }
    this.desired = next;
    this.cancelSend?.();
    this.cancelSend = this.platform.schedule(() => { void this.send(); }, SELECTION_DEBOUNCE_MS);
  }

  private async send(): Promise<void> {
    this.cancelSend = undefined;
    const want = this.desired;
    if (!want || this.sending) return;
    const base = this.expected?.ids ?? this.confirmed;
    if (sameSet(want, base)) {
      this.desired = undefined; // flipped and flipped back: nothing to send
      this.push();
      return;
    }
    const feature = this.zone.features?.find(f => f?.name === 'room_iq_sensors');
    const raw = Array.isArray(feature?.sensors) ? (feature.sensors as Array<Record<string, unknown>>) : [];
    const weight = 1 / want.size;
    const body = raw.map(s => ({ ...s, weight: want.has(Number(s.id)) ? weight : 0 }));
    this.sending = true;
    this.desired = undefined;
    try {
      await this.nexia.updateActiveSensors(this.zone, body);
      this.expected = { ids: want, until: this.platform.now() + SELECTION_SETTLE_MS };
      this.warnedNotApplied = false;
      this.platform.log.info(`[${this.label()}] Zone temperature now uses: ${describe(want, this.names)}.`);
    } catch (e) {
      this.platform.log.error(`[${this.label()}] Could not change which sensors are used: ${(e as Error).message}`);
      this.platform.requestPollSoon();
    } finally {
      this.sending = false;
    }
    if (this.desired) {
      // Flipped again while that was being sent: send the newer choice after its own pause.
      this.cancelSend = this.platform.schedule(() => { void this.send(); }, SELECTION_DEBOUNCE_MS);
    } else {
      this.push();
    }
  }
}

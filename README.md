# homebridge-trane-nexia

[![npm version](https://img.shields.io/npm/v/homebridge-trane-nexia)](https://www.npmjs.com/package/homebridge-trane-nexia)
[![npm downloads](https://img.shields.io/npm/dt/homebridge-trane-nexia)](https://www.npmjs.com/package/homebridge-trane-nexia)
[![license](https://img.shields.io/npm/l/homebridge-trane-nexia)](LICENSE)
[![verified-by-homebridge](https://img.shields.io/badge/homebridge-verified-blueviolet?color=%23491F59&style=flat)](https://github.com/homebridge/homebridge/wiki/Verified-Plugins)

A [Homebridge](https://homebridge.io) dynamic-platform plugin that exposes **Trane** and **American Standard** thermostats to Apple Home via the Nexia cloud API.

Auto-discovers every thermostat and zone on your account. Each zone becomes one HomeKit `Thermostat` accessory with full read/write support for temperature, mode, and humidity.

**Tested devices:** XL824, XL850 (and expected to work with XL950, XL1050 and any other Nexia-connected thermostat)  
**Tested platform:** Synology DSM 7 with `homebridge-syno-spk` 4.1.2, Node 22

---

## Why cloud?

These thermostats accept no inbound connections on the local network — they only make outbound calls to Nexia. Port scans, mDNS, and SSDP discovery confirm there is no local API surface. The Nexia cloud is the only integration path.

No passwords are stored. The plugin uses a long-lived **Mobile ID + API Key** pair that you generate once via the Nexia web UI (see [Get credentials](#step-1-get-credentials) below).

---

## Requirements

- Homebridge >= 1.8.0
- Node >= 18.0.0 (uses built-in `fetch` — no native dependencies)
- A Trane Home, Nexia, or American Standard (ASair) account linked to your thermostat(s)

---

## Installation

### Standard Homebridge (Linux / macOS / Raspberry Pi)

```sh
sudo hb-service add homebridge-trane-nexia
```

Or via the Homebridge Config UI X web interface: search for `homebridge-trane-nexia` and click **Install**.

### Synology DSM 7 (homebridge-syno-spk)

`hb-service add` on older SPK builds rejects local file paths. Use one of the two methods below.

#### Method A — Install from npm registry (recommended)

```sh
ssh admin@<nas-ip>
sudo hb-service add homebridge-trane-nexia
```

#### Method B — Install from local tarball

Use this method to install a build that is not on npm, such as a local test build.

**1. Copy the tarball to the NAS** (from your Mac, using the Homebridge shared folder over SMB):

- In Finder → Go → Connect to Server → `smb://<nas-ip>`
- Open the **homebridge** share
- Drop `homebridge-trane-nexia-X.X.X.tgz` into the root of the share

Or via SCP:
```sh
scp homebridge-trane-nexia-X.X.X.tgz admin@<nas-ip>:/volume1/homebridge/
```

**2. Install via npm into the Homebridge storage prefix:**

```sh
ssh admin@<nas-ip>
sudo /usr/local/bin/npm install --prefix /volume1/homebridge /volume1/homebridge/homebridge-trane-nexia-X.X.X.tgz
```

**3. Fix ownership and permissions** (critical — `sudo npm` installs as root; Homebridge runs as the `homebridge` user and cannot read root-owned files):

```sh
sudo chown -R homebridge:homebridge /volume1/homebridge/node_modules/homebridge-trane-nexia
sudo chmod -R 755 /volume1/homebridge/node_modules/homebridge-trane-nexia
```

**4. Restart Homebridge:**

```sh
sudo hb-service restart
```

**5. Verify the plugin loaded:**

```sh
sudo -u homebridge node -e "require('/volume1/homebridge/node_modules/homebridge-trane-nexia/dist/index.js')"
```

No output = clean load. If you see `Cannot find module`, the permissions fix in step 3 was not applied correctly.

---

## Step 1 — Get credentials

The plugin does not use your Nexia password. Instead, you register a "mobile device" on the Nexia website and exchange an activation code for a permanent **Mobile ID** and **API Key**.

1. Open the correct portal for your account:
   - **Trane Home:** https://www.tranehome.com
   - **Legacy Nexia / American Standard:** https://www.mynexia.com (redirects to tranehome.com)
   - **American Standard (ASair):** https://asairhome.com

2. Log in with the same credentials you use in the mobile app.

3. Open your house. Note the numeric **House ID** in the URL — it looks like `/houses/1234567`. You'll need this for the config.

4. In the site header, click **Mobile** → **Add Mobile Device**.  
   - Name it anything (e.g. "Homebridge")  
   - Set **Mobile Connection** to **Wifi**  
   - Save

5. Find the new entry in the device list → click **Get Activation Code**. You'll see a 12-digit code. Copy it — it is single-use.

6. Run the activation helper (included in the plugin):

   ```sh
   # Trane Home accounts (default):
   npx nexia-activate 123456789012

   # Legacy Nexia accounts:
   npx nexia-activate --brand nexia 123456789012

   # American Standard accounts:
   npx nexia-activate --brand asair 123456789012
   ```

   Output:
   ```
   mobileId: 1234567
   apiKey:   abcdef1234567890abcdef1234567890
   ```

   Save these — you will not be able to retrieve the API key again without generating a new activation code.

---

## Step 2 — Configure

Open the Homebridge Config UI at `http://<homebridge-ip>:8581`, go to **Config**, and add the following to the `"platforms"` array:

```json
{
  "platform": "TraneNexia",
  "name": "Trane Nexia",
  "brand": "trane",
  "mobileId": "YOUR_MOBILE_ID",
  "apiKey": "YOUR_API_KEY",
  "houseId": "YOUR_HOUSE_ID",
  "pollInterval": 30
}
```

### All config options

| Key            | Required | Default  | Description |
| -------------- | -------- | -------- | ----------- |
| `platform`     | yes      | —        | Must be `"TraneNexia"` |
| `name`         | yes      | —        | Display name (any string) |
| `brand`        | yes      | `"trane"` | `"trane"`, `"nexia"`, or `"asair"` |
| `mobileId`     | yes      | —        | From `nexia-activate` |
| `apiKey`       | yes      | —        | From `nexia-activate` |
| `houseId`      | no       | auto     | Numeric house ID from the URL. Omit to auto-discover from session. |
| `pollInterval` | no       | `30`     | Seconds between Nexia API polls, from 10 to 600. A value outside that range, or one that is not a number, is replaced by the nearest limit (or 30) and noted in the log. |
| `outdoorTemperatureSensor` | no | `true` | Expose a HomeKit temperature sensor for the outdoor reading. Set `false` to disable. |
| `remoteSensors` | no | `true` | Expose each RoomIQ remote sensor as a HomeKit temperature sensor. Set `false` to disable. |
| `remoteSensorSelection` | no | `false` | Add switches to choose which RoomIQ sensors the thermostat averages. Changes thermostat settings. |
| `appVersion`   | no       | —        | Only needed for `brand: "asair"` (sent as `X-AppVersion`). |
| `apiUrl`       | no       | —        | Override the Nexia API base URL (for debugging). |
| `debug`        | no       | `false`  | Verbose logging: every Nexia request, plus a per-thermostat summary of what the plugin read. Shown in the normal Homebridge log; you do not need to enable Homebridge's own debug mode. |

---

## What each accessory exposes

One HomeKit **Thermostat** accessory is created per zone. On single-zone thermostats the accessory is named after the thermostat; on multi-zone units the name is `"<Thermostat> <Zone>"`.

| HomeKit characteristic       | Source in Nexia API |
| ---------------------------- | ------------------- |
| `CurrentTemperature`         | `zone.temperature` — converted from °F or °C based on the thermostat's native scale |
| `TargetTemperature`          | Heating or cooling setpoint, or midpoint of both in AUTO mode |
| `CurrentHeatingCoolingState` | Parsed from `thermostat.system_status` ("Heating" → HEAT, "Cooling" → COOL, anything else → OFF) |
| `TargetHeatingCoolingState`  | `zone.current_zone_mode` (OFF / HEAT / COOL / AUTO) |
| `TemperatureDisplayUnits`    | `thermostat` feature `scale` field (`"f"` or `"c"`) |
| `CurrentRelativeHumidity`    | `thermostat.indoor_humidity` — only registered if the thermostat reports humidity |

**Accessory Information:**

| Field              | Source |
| ------------------ | ------ |
| Manufacturer       | `thermostat.manufacturer` (defaults to "Trane") |
| Model              | `features[advanced_info].items[label="Model"]` |
| Serial Number      | `features[advanced_info].items[label="AUID"]` |
| Firmware Revision  | `features[advanced_info].items[label="Firmware Version"]` |

### Outdoor temperature sensor

If any thermostat on the account reports `has_outdoor_temperature`, the plugin adds one additional HomeKit **Temperature Sensor** accessory named "Outdoor Temperature" (shared across the house — Nexia reports a single outdoor reading, not one per thermostat). Disable it with `"outdoorTemperatureSensor": false` in the config.

### Remote (RoomIQ) sensors

**UX360 (Trane / American Standard Link):** wireless sensors may not be available as separate accessories. On the one UX360 system checked ([#10](https://github.com/drewan50/homebridge-trane-nexia/issues/10)), Nexia sent no sensor list, so the plugin had nothing to show. The thermostat still averages the sensor into its own temperature, which the thermostat tile shows.

If a thermostat has wireless RoomIQ sensors, each one gets its own accessory, named after the sensor in the Nexia app:

| HomeKit service / characteristic | Source in Nexia API |
| -------------------------------- | ------------------- |
| Temperature Sensor `CurrentTemperature` | `room_iq_sensors.sensors[].temperature` (converted to °C), ignored while `temperature_valid` is false |
| Temperature Sensor `StatusActive` | `connected` |
| Humidity Sensor `CurrentRelativeHumidity` | `humidity`, only when the sensor reports a valid one |
| Battery `BatteryLevel` / `StatusLowBattery` | `battery_level` / `battery_low`, only for sensors with a battery |

A thermostat's own sensor and hardwired zone sensors are not added separately: the thermostat tile already shows the zone temperature, which is the average of the sensors selected in the Nexia app. Sensor readings come from the regular poll, so this adds no requests to Nexia. The plugin does not ask the thermostat to refresh them, so they can lag behind the room; keep that in mind for automations. Choose which sensors count toward the average in the Nexia app, or with the optional switches below. Disable these accessories with `"remoteSensors": false`.

#### Choosing which sensors the thermostat uses (optional)

With `"remoteSensorSelection": true`, each zone with two or more RoomIQ sensors also gets a "<Thermostat> Sensors" accessory (on zoned systems, "<Zone> Sensors") with one switch per sensor, the thermostat's built-in sensor included ("Use Hallway Thermostat", "Use Bedroom"). A switch that is on means that sensor counts toward the temperature the thermostat controls to; the chosen sensors are weighted equally, as in the Nexia app. Use them in scenes and automations, for example "Bedroom only" at night.

- Flips are collected for 5 seconds, then sent as one change (`update_active_sensors`).
- The thermostat needs at least one sensor. If a change would turn every switch off, nothing is sent and the switches go back. This is checked after the 5 seconds, so a scene can swap one sensor for another in either order.
- Nexia applies the change in the background; the switches keep showing the new choice while it does, until the first successful update after 90 seconds at the latest. If a change fails, the switches go back to what the thermostat reports and the error is logged.
- Changing the sensors changes the temperature the thermostat sees, so it can start or stop heating or cooling right away.
- Until Nexia says which sensors are used, the switches show "No Response". A sensor removed from the thermostat shows off, and its switch is removed after it has been missing for several minutes.
- Tested on a real XL824 with one wireless sensor. Zones with three or more sensors are untested.

Remote sensor support and the selection switches were contributed by [Greg Fiumara (@gfiumara)](https://github.com/gfiumara).

### Writing setpoints

| Mode   | What gets sent |
| ------ | -------------- |
| HEAT   | `{ heat: <value> }` |
| COOL   | `{ cool: <value> }` |
| AUTO   | `{ heat: midpoint − half_spread, cool: midpoint + half_spread }` — preserves the existing spread between setpoints |
| OFF    | No-op (Apple Home shouldn't send setpoint changes in OFF mode, but the plugin ignores them if it does) |

---

## Troubleshooting

### "No plugin was found for the platform TraneNexia"

Either the plugin is not installed in Homebridge's storage path, or it has a load error that Homebridge is swallowing silently. Check both:

```sh
# Confirm the files are there
ls /volume1/homebridge/node_modules/homebridge-trane-nexia/dist/

# Confirm the plugin loads without error (must run as homebridge user)
sudo -u homebridge node -e "require('/volume1/homebridge/node_modules/homebridge-trane-nexia/dist/index.js')"
```

If the second command fails with `Cannot find module` even though the files are present, fix permissions:

```sh
sudo chown -R homebridge:homebridge /volume1/homebridge/node_modules/homebridge-trane-nexia
sudo chmod -R 755 /volume1/homebridge/node_modules/homebridge-trane-nexia
sudo hb-service restart
```

### Plugin does not appear in the Homebridge UI plugin list

The Homebridge Config UI X only lists plugins installed via `hb-service add`. Installing via raw `npm install` puts the plugin in the right place for Homebridge to load it, but the UI won't list it under Plugins. This is cosmetic — the plugin will still work. To make it appear, reinstall it with `hb-service add homebridge-trane-nexia` (Method A above).

### "hb-service add" returns "Invalid Plugin name."

Some older `homebridge-syno-spk` versions do not accept local file paths in `hb-service add`. Use the [Method B tarball install](#method-b----install-from-local-tarball) instructions above.

### Activation returns HTTP 401 or 404

- Wrong `--brand` flag. Trane Home accounts use `--brand trane` (default). Legacy Nexia accounts use `--brand nexia`. American Standard uses `--brand asair`.
- The activation code was already used. Go back to the web UI, delete the mobile device entry, and create a new one to get a fresh code.
- The code expired. Activation codes expire quickly — run `nexia-activate` immediately after copying the code.

### Thermostat shows wrong state / temperature not updating

Turn on the plugin's debug logging and look at the Homebridge log:

1. In the Homebridge UI open **Plugins → Trane Nexia → Settings**, tick **Verbose debug logging**, and save. (Or add `"debug": true` to the `TraneNexia` block in `config.json`.) This is a plugin setting, **not** a command to type in the Homebridge terminal, and you do not need to turn on Homebridge's own debug mode.
2. Restart Homebridge.
3. Open the log (Homebridge UI → **Logs**, or `sudo hb-service logs`). You will see `[nexia]` lines for each request, and `[debug]` lines saying what the plugin read for each thermostat zone: the mode and which field it came from, the zone and system status, the temperature and the setpoints, plus the `[debug] sensors:` lines described below.

#### A RoomIQ sensor does not appear

With debug logging on, the plugin also writes a few `[debug] sensors:` lines once after each start, saying what Nexia's answer holds about sensors. [Open an issue](https://github.com/drewan50/homebridge-trane-nexia/issues) with your thermostat model and paste the `[debug]` lines. Paste only those: `[nexia]` lines contain your house and zone ids. The `[debug] sensors:` lines hold flags, counts and Nexia's own type and field names, never your names, ids, serial numbers or readings. The other `[debug]` line, one per thermostat zone, does include the zone or thermostat name (in square brackets), its temperature and its setpoints: replace the name if you prefer. Read the lines over before posting. Sensor support has only been tried on an XL824.

#### Wrong mode or "No Response"

If a tile shows the wrong mode (for example "Off" while the thermostat is set to Cool), or "No Response", please [open an issue](https://github.com/drewan50/homebridge-trane-nexia/issues) with your thermostat model (for example UX360) and paste the `[debug]` line for that thermostat, plus any `Could not read the thermostat mode` warning. These lines contain no Mobile ID or API Key and no address. The per-zone line does include the zone or thermostat name, temperature and setpoints (replace the name if you prefer), so read them over before posting.

### A thermostat shows "No Response" in the Home app

The plugin could not tell which mode that thermostat is in (the Nexia response had no mode field it recognizes), and it never saw a readable mode since starting. It prefers "No Response" to showing a wrong mode. The Homebridge log has a `Could not read the thermostat mode` warning listing the fields it found: please paste it, with the `[debug]` line, in an issue. It will fix itself the moment a readable mode comes back.

### A temperature or mode change jumps back after a moment

Since 1.1.4 the Home app is answered immediately and the change is sent to Nexia in the background: a round trip from Nexia's cloud to the thermostat can take several seconds, and Homebridge warns about plugins that make the Home app wait. If Nexia can't be reached or rejects the change, the tile returns to what the thermostat last reported, the Homebridge log has an error such as `failed to set setpoints {...}`, and the plugin re-reads the thermostat a moment later. Changes made in quick succession (dragging the slider) are combined, so only the last value is sent.

Nexia is given up to 15 seconds per attempt, and one more attempt after a DNS failure, so a failure can show up to about half a minute after you made the change; until then the tile shows the new value. If this happens often, check that the machine running Homebridge can resolve and reach `www.tranehome.com`. An `EAI_AGAIN` in the log is a DNS problem on that machine, not on Nexia's side.

### Temperatures only update every 30 seconds

By design. The plugin polls the Nexia cloud API on a configurable interval (`pollInterval`, default 30s). Nexia does not offer push notifications to third-party integrations. Lowering `pollInterval` increases API call frequency — values below 15s are not recommended.

### Temperature only adjusts in 2°F jumps (even numbers only)

Fixed in v0.1.1. Earlier versions advertised a `minStep` in °C that didn't map cleanly onto whole °F values, so the Home app fell back to 1°C (~2°F) per tap. As of v0.1.1 the plugin advertises `minStep: 0.1` for Fahrenheit thermostats and lets the Home app do its own 1°F stepping.

Because iOS caches each accessory's characteristic metadata, upgrading to v0.1.1 causes both thermostats to be re-created with a new internal ID so the Home app picks up the corrected step size. This is a one-time event: you'll see them disappear and reappear in the Home app after restarting Homebridge, and you'll need to re-assign rooms and re-add them to any automations/scenes that referenced them.

---

## Development

```sh
git clone https://github.com/drewan50/homebridge-trane-nexia.git
cd homebridge-trane-nexia
npm install
npm run build       # compiles TypeScript → dist/
npm pack            # produces homebridge-trane-nexia-X.X.X.tgz for local install
```

To test against a real account, copy `nexia-credentials.json.example` to `nexia-credentials.json`, fill in your credentials, and run:

```sh
node scripts/verify-client.js
```

This prints what each HomeKit accessory will look like — current temp, target temp, mode, setpoint range, humidity — without starting Homebridge or touching HAP.

```sh
npm test            # builds, then runs the unit tests (Node's built-in test runner)
```

The Nexia API has no public specification, so the tests use small synthetic payloads in `test/fixtures/`, modeled on the shapes seen so far. They cover how a thermostat's mode and activity are read and how the HomeKit accessory reacts. Meaningful end-to-end testing still needs real credentials (`scripts/verify-client.js`). If your thermostat model is not covered, a sanitized payload (remove IDs, serial numbers, names and addresses) is the most useful thing you can contribute.

---

## Project structure

```
src/
  index.ts                 — Homebridge plugin entry point
  platform.ts              — DynamicPlatformPlugin: discovery, polling, accessory lifecycle
  thermostatAccessory.ts   — HomeKit Thermostat service mapping and set handlers
  outdoorSensorAccessory.ts — Outdoor temperature sensor
  remoteSensorAccessory.ts — RoomIQ remote sensor accessory
  sensorSelectionAccessory.ts — Switches choosing which RoomIQ sensors are used
  settings.ts              — Brand URLs, platform name constants
  nexia/
    client.ts              — HTTP client: activate, getHouse, setZoneMode, setSetpoints
    types.ts               — TypeScript interfaces for Nexia API responses
    zoneState.ts           — Pure functions: which mode a zone is in and what it is doing (tested)
    roomIq.ts              — Pure functions: reading RoomIQ sensor data
    sensorSummary.ts       — Pure functions: the sanitized sensor summary for bug reports
test/                      — Unit tests (node:test) and synthetic payload fixtures
bin/
  nexia-activate.js        — CLI helper to exchange an activation code for mobileId + apiKey
scripts/
  verify-client.js         — End-to-end data validation script (requires real credentials)
config.schema.json         — Homebridge Config UI X form schema
```

---

## Disclaimer

This project is not affiliated with, endorsed by, or sponsored by Trane Technologies, American Standard, or Nexia. "Trane", "American Standard", and "Nexia" are trademarks of their respective owners, used here only to describe compatibility. The plugin talks to the same cloud API the official mobile apps use; use at your own risk.

## Credits

- [Greg Fiumara (@gfiumara)](https://github.com/gfiumara): RoomIQ remote sensors ([#7](https://github.com/drewan50/homebridge-trane-nexia/pull/7)) and sensor selection switches ([#8](https://github.com/drewan50/homebridge-trane-nexia/pull/8)).

## License

[MIT](LICENSE)

# Biometric Device Integration

Staffivo supports a vendor-neutral JSON push API and now includes a native eSSL/ZKTeco-style iClock ADMS receiver for terminals that expose the ADMS protocol.

## Native eSSL ADMS receiver

The K90 Pro advertises push-data support and TCP/IP communication. Its ADMS mode can send the standard iClock-style requests used by compatible attendance terminals. Staffivo now accepts:

- `GET /iclock/cdata?SN=<SERIAL>` — device handshake/registration heartbeat
- `POST /iclock/cdata?SN=<SERIAL>&table=ATTLOG&Stamp=<STAMP>` — attendance logs
- `GET /iclock/getrequest?SN=<SERIAL>` — command polling
- `POST /iclock/devicecmd?SN=<SERIAL>` — command result callback

The ADMS receiver identifies the tenant by the registered device serial number, updates the device heartbeat, parses tab-separated ATTLOG rows, maps the device PIN to `employees.biometric_pin`, and sends the event through the same `ingestPunch` attendance engine used by the existing device API.

### ATTLOG mapping

The receiver supports the common fields:

1. PIN / employee biometric PIN
2. Local device timestamp
3. Status
4. Verify mode
5. Work code

Rows are treated as `punchType=auto`; Staffivo's attendance engine determines the effective in/out interval from the punch sequence. A deterministic SHA-256 event ID makes the same ADMS row idempotent across retries.

Device-local timestamps without an offset default to IST (`+05:30`). Change `ADMS_TIMEZONE_OFFSET` in the server environment for another deployment.

## Device setup prerequisites

Before connecting a K90 Pro:

1. Register the physical device in **Staffivo → Devices** using the exact serial number shown by the terminal.
2. For each worker who will use the machine, set the same number used on the biometric terminal as **Biometric PIN** in the Staffivo employee record.
3. Confirm the K90 Pro can reach the target ADMS server over the configured network.
4. Point the terminal's ADMS/Cloud Server settings to the Staffivo ADMS receiver.

Do not guess the server port or HTTPS behavior from a generic eSSL guide. Confirm the exact firmware's ADMS/HTTPS options first. A third-party K90 setup reference shows an HTTPS toggle on some configurations, while the official K90 Pro specification only guarantees Push Data and TCP/IP, so the actual menu/firmware must be verified on the physical unit.

## Existing generic device API

For adapters that cannot speak ADMS directly, Staffivo also accepts:

### Device authentication

Send these headers on every request:

- `X-Device-Serial`: the serial number registered in Staffivo
- `X-Device-Key`: the current API key shown when the device is registered or its key is rotated

### Single punch

`POST /api/v1/devices/punch`

```json
{
  "biometricPin": "1001",
  "punchTime": "2026-09-16T09:12:00+05:30",
  "punchType": "auto",
  "verifyMode": "fingerprint",
  "externalEventId": "DEVICE123-00004567",
  "rawPayload": { "vendor": "example" }
}
```

### Offline batch sync

The same endpoint accepts up to 500 events through a `punches` array. Past timestamps are accepted for offline synchronization; timestamps more than five minutes in the future are rejected.

### Heartbeat

`POST /api/v1/devices/heartbeat`

The server records `last_heartbeat`; the admin device list treats a terminal with no heartbeat for five minutes as offline.

## Security note

The native ADMS wire protocol authenticates the device primarily by its registered serial number because many terminals do not support arbitrary custom authentication headers. Staffivo rejects unregistered/ambiguous serial numbers, rate-limits the ADMS endpoints, and does not expose command execution yet. A production deployment should use HTTPS whenever the terminal firmware supports it; if the terminal firmware can only send plain HTTP, use a dedicated secure gateway/bridge rather than sending attendance traffic unencrypted over the public internet.

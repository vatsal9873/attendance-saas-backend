const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

const deviceService = read('server/services/device_service.js');
const deviceRoutes = read('server/routes/device_routes.js');
const deviceAuth = read('server/middleware/device_auth.js');
const schema = read('server/db/schema.sql');
const devicesPage = read('public/devices.html');

assert(deviceService.includes('externalEventId'));
assert(deviceService.includes('Invalid punch timestamp.'));
assert(deviceService.includes('cannot be more than 5 minutes in the future'));
assert(deviceService.includes("INTERVAL '5 seconds'"));
assert(deviceService.includes('duplicate: true'));
assert(deviceRoutes.includes('punches.length > 500'));
assert(deviceRoutes.includes('p.externalEventId'));
assert(deviceRoutes.includes('p.eventId'));
assert(deviceRoutes.includes('p.id'));
assert(deviceRoutes.includes('p.uid'));
assert(deviceRoutes.includes("router.post('/:id/rotate-key'"));
assert(deviceRoutes.includes('Device API key rotated'));
assert(deviceRoutes.includes("INTERVAL '5 minutes'"));
assert(deviceAuth.includes("last_heartbeat = NOW()"));
assert(schema.includes('external_event_id VARCHAR(255)'));
assert(schema.includes('unique_device_external_event'));
assert(schema.includes('idx_punch_logs_employee_time'));
assert(devicesPage.includes('rotateKey'));

for (const file of [
  'server/services/device_service.js', 'server/routes/device_routes.js',
  'server/middleware/device_auth.js', 'public/devices.html'
]) assert(fs.existsSync(path.join(root, file)), `Missing ${file}`);

console.log('Phase 5 biometric integration regression checks passed.');

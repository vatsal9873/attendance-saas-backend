const assert = require('assert');
const {
  splitAdmsRows,
  parseAttlogRows,
  mapVerifyMode,
  parseDeviceTimestamp,
  buildExternalEventId,
  buildAdmsOptions,
} = require('../server/services/adms_service');

const sample = [
  '1001\t2026-09-22 09:01:02\t0\t1\t0\t0\t0',
  '1001\t2026-09-22 18:02:10\t1\t1\t0\t0\t0',
].join('\r\n');

assert.deepStrictEqual(splitAdmsRows(sample), [
  '1001\t2026-09-22 09:01:02\t0\t1\t0\t0\t0',
  '1001\t2026-09-22 18:02:10\t1\t1\t0\t0\t0',
]);

const rows = parseAttlogRows(sample);
assert.strictEqual(rows.length, 2);
assert.strictEqual(rows[0].biometricPin, '1001');
assert.strictEqual(rows[0].deviceTime, '2026-09-22 09:01:02');
assert.strictEqual(rows[0].verifyCode, '1');

assert.strictEqual(mapVerifyMode('1'), 'fingerprint');
assert.strictEqual(mapVerifyMode('3'), 'card');
assert.strictEqual(mapVerifyMode('999'), 'adms-999');

const parsed = parseDeviceTimestamp('2026-09-22 09:01:02', '+05:30');
assert.strictEqual(parsed.toISOString(), '2026-09-22T03:31:02.000Z');

const idA = buildExternalEventId('K90SN', '123', rows[0]);
const idB = buildExternalEventId('K90SN', '123', rows[0]);
assert.strictEqual(idA, idB);
assert.strictEqual(idA.length, 64);

assert.ok(buildAdmsOptions('K90SN').includes('GET OPTION FROM: K90SN'));
assert.ok(buildAdmsOptions('K90SN').includes('Realtime=1'));

console.log('ADMS parser regression passed.');

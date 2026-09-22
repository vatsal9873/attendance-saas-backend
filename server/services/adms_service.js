const crypto = require('crypto');

const VERIFY_MODE_MAP = {
  '1': 'fingerprint',
  '2': 'password',
  '3': 'card',
  '4': 'fingerprint',
  '5': 'face',
  '15': 'face',
};

function normalizeAdmsBody(body) {
  if (body == null) return '';
  if (typeof body === 'string') return body.replace(/^\uFEFF/, '');
  return String(body);
}

function splitAdmsRows(body) {
  return normalizeAdmsBody(body)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map(line => line.trimEnd())
    .filter(line => line.trim().length > 0);
}

function parseAttlogRows(body) {
  return splitAdmsRows(body).map((line, index) => {
    const fields = line.split('\t');
    return {
      lineNumber: index + 1,
      raw: line,
      biometricPin: String(fields[0] || '').trim(),
      deviceTime: String(fields[1] || '').trim(),
      status: String(fields[2] || '').trim(),
      verifyCode: String(fields[3] || '').trim(),
      workCode: String(fields[4] || '').trim(),
      reserved: fields.slice(5),
    };
  });
}

function mapVerifyMode(code) {
  const normalized = String(code || '').trim();
  if (VERIFY_MODE_MAP[normalized]) return VERIFY_MODE_MAP[normalized];
  if (!normalized) return 'fingerprint';
  return 'adms-' + normalized;
}

function parseDeviceTimestamp(value, timezoneOffset = process.env.ADMS_TIMEZONE_OFFSET || '+05:30') {
  const raw = String(value || '').trim();
  if (!raw) throw new Error('ADMS attendance row is missing a timestamp.');

  // K90/iClock-style ADMS commonly sends YYYY-MM-DD HH:mm:ss without
  // a timezone. Staffivo defaults that local device time to IST, configurable
  // through ADMS_TIMEZONE_OFFSET for another deployment.
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)) {
    return new Date(raw.replace(' ', 'T') + timezoneOffset);
  }
  return new Date(raw);
}

function buildExternalEventId(serial, stamp, row) {
  return crypto
    .createHash('sha256')
    .update([serial, stamp || '', row.raw || ''].join('\n'))
    .digest('hex');
}

function buildAdmsOptions(serial) {
  const stamp = Math.floor(Date.now() / 1000);
  return [
    'GET OPTION FROM: ' + serial,
    'STAMP=' + stamp,
    'ATTLOGSTAMP=' + stamp,
    'OPERLOGStamp=0',
    'ATTPHOTOStamp=0',
    'ErrorDelay=30',
    'Delay=10',
    'TransTimes=00:00;23:59',
    'TransInterval=1',
    'Realtime=1',
    'Encrypt=None',
  ].join('\n') + '\n';
}

module.exports = {
  normalizeAdmsBody,
  splitAdmsRows,
  parseAttlogRows,
  mapVerifyMode,
  parseDeviceTimestamp,
  buildExternalEventId,
  buildAdmsOptions,
};

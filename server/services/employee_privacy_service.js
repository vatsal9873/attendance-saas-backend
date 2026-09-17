const crypto = require('crypto');

function getEncryptionKey() {
  const source = process.env.EMPLOYEE_DATA_ENCRYPTION_KEY || process.env.JWT_SECRET || process.env.SESSION_SECRET;
  if (!source) {
    throw new Error('Employee data encryption secret is not configured. Set EMPLOYEE_DATA_ENCRYPTION_KEY.');
  }
  return crypto.createHash('sha256').update(`${source}|employee-data-v1`).digest();
}

function encryptObject(value) {
  if (value === null || value === undefined) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), iv);
  const plaintext = Buffer.from(JSON.stringify(value), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv.toString('base64url'), tag.toString('base64url'), encrypted.toString('base64url')].join('.');
}

function encryptBuffer(buffer) {
  if (!Buffer.isBuffer(buffer)) throw new Error('A Buffer is required.');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(buffer), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv.toString('base64url'), tag.toString('base64url'), encrypted.toString('base64url')].join('.');
}

function decryptBuffer(payload) {
  if (!payload) return null;
  const [ivPart, tagPart, dataPart] = String(payload).split('.');
  if (!ivPart || !tagPart || !dataPart) throw new Error('Invalid encrypted employee document format.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', getEncryptionKey(), Buffer.from(ivPart, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(dataPart, 'base64url')), decipher.final()]);
}

function decryptObject(payload) {
  if (!payload) return null;
  const [ivPart, tagPart, dataPart] = String(payload).split('.');
  if (!ivPart || !tagPart || !dataPart) throw new Error('Invalid encrypted employee data format.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', getEncryptionKey(), Buffer.from(ivPart, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataPart, 'base64url')),
    decipher.final(),
  ]);
  return JSON.parse(decrypted.toString('utf8'));
}

function maskAadhaar(value) {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.length === 12 ? `XXXX-XXXX-${digits.slice(-4)}` : null;
}

function maskPan(value) {
  const pan = String(value || '').trim().toUpperCase();
  return /^[A-Z0-9]{10}$/.test(pan) ? `XXXXX${pan.slice(-5)}` : null;
}

function maskBankAccount(value) {
  const digits = String(value || '').replace(/\s/g, '');
  return digits.length >= 4 ? `••••${digits.slice(-4)}` : null;
}

function maskPrivateData(privateData) {
  const value = privateData || {};
  const masked = { ...value };
  delete masked.aadhaar;
  delete masked.pan;
  delete masked.bankAccountNumber;
  masked.aadhaarMasked = maskAadhaar(value.aadhaar) || value.aadhaarMasked || null;
  masked.panMasked = maskPan(value.pan) || value.panMasked || null;
  masked.bankAccountMasked = maskBankAccount(value.bankAccountNumber) || value.bankAccountMasked || null;
  return masked;
}

module.exports = {
  encryptObject,
  decryptObject,
  encryptBuffer,
  decryptBuffer,
  maskPrivateData,
};

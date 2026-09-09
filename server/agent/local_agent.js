/**
 * Local Biometric Device Bridge Agent
 * 
 * Runs on a local computer/mini-PC at the client company's site.
 * Bridges local biometric machines (via SDK, TCP/ADMS, or serial) to your Cloud SaaS backend.
 * 
 * Features:
 * - Device Key authentication
 * - Heartbeat keep-alive every 60s
 * - Offline buffer queue (retries automatically when internet reconnects)
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

// Configuration (loaded from env or config file)
const CONFIG = {
  backendUrl: process.env.BACKEND_URL || 'http://localhost:3000',
  deviceSerial: process.env.DEVICE_SERIAL || 'BIO-ACME-01',
  deviceKey: process.env.DEVICE_KEY || 'acme_device_main_gate_secret_2026',
  heartbeatIntervalMs: 60 * 1000,
  queueFile: path.join(__dirname, 'offline_punch_queue.json')
};

// Simple fetch-like HTTP client
function request(urlPath, method = 'POST', body = null) {
  return new Promise((resolve, reject) => {
    const isHttps = CONFIG.backendUrl.startsWith('https');
    const client = isHttps ? https : http;
    const fullUrl = new URL(urlPath, CONFIG.backendUrl);

    const postData = body ? JSON.stringify(body) : '';

    const req = client.request(
      fullUrl,
      {
        method,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(postData),
          'X-Device-Serial': CONFIG.deviceSerial,
          'X-Device-Key': CONFIG.deviceKey
        },
        timeout: 10000
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(data);
            if (res.statusCode >= 200 && res.statusCode < 300) {
              resolve(parsed);
            } else {
              reject(new Error(parsed.error || `HTTP ${res.statusCode}`));
            }
          } catch (e) {
            resolve({ raw: data, status: res.statusCode });
          }
        });
      }
    );

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Connection timed out'));
    });

    if (postData) req.write(postData);
    req.end();
  });
}

// Offline queue management
function loadQueue() {
  if (fs.existsSync(CONFIG.queueFile)) {
    try {
      return JSON.parse(fs.readFileSync(CONFIG.queueFile, 'utf8'));
    } catch (e) {
      return [];
    }
  }
  return [];
}

function saveQueue(queue) {
  fs.writeFileSync(CONFIG.queueFile, JSON.stringify(queue, null, 2));
}

async function flushQueue() {
  const queue = loadQueue();
  if (queue.length === 0) return;

  console.log(`[Agent] Attempting to flush ${queue.length} offline buffered punches to cloud...`);
  try {
    const res = await request('/api/v1/devices/punch', 'POST', { punches: queue });
    console.log(`[Agent] Successfully synced offline batch:`, res.message);
    saveQueue([]); // Clear queue
  } catch (err) {
    console.warn(`[Agent] Cloud still unreachable, keeping punches in offline queue. (${err.message})`);
  }
}

// Forward punch to cloud
async function forwardPunch(punch) {
  try {
    const res = await request('/api/v1/devices/punch', 'POST', punch);
    console.log(`[Agent] Punch synced instantly for PIN ${punch.biometricPin}:`, res.message);
  } catch (err) {
    console.warn(`[Agent] Failed to push punch directly. Saving to local offline queue... (${err.message})`);
    const queue = loadQueue();
    queue.push({
      ...punch,
      bufferedAt: new Date().toISOString()
    });
    saveQueue(queue);
  }
}

// Periodic heartbeat
async function sendHeartbeat() {
  try {
    await request('/api/v1/devices/heartbeat', 'POST', {});
    await flushQueue(); // Attempt flushing whenever heartbeat succeeds
  } catch (err) {
    console.warn(`[Agent] Heartbeat failed: ${err.message}`);
  }
}

function start() {
  console.log('========================================================');
  console.log(' Biometric Local Bridge Agent Running');
  console.log(` Backend: ${CONFIG.backendUrl}`);
  console.log(` Device Serial: ${CONFIG.deviceSerial}`);
  console.log('========================================================');

  // Initial heartbeat
  sendHeartbeat();
  setInterval(sendHeartbeat, CONFIG.heartbeatIntervalMs);
}

module.exports = {
  start,
  forwardPunch,
  CONFIG
};

if (require.main === module) {
  start();
}

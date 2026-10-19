// tools/mqtt-test.js — SAFE MQTT connection diagnostic (safe: hides secrets)
// Run:  node tools/mqtt-test.js
const path = require('path');
const REPO = path.resolve(__dirname, '..');
require('dotenv').config({ path: path.join(REPO, 'server', '.env') });
const mqtt = require('mqtt');

const URL  = process.env.MQTT_URL  || '';
const USER = process.env.MQTT_USER || '';
const PASS = process.env.MQTT_PASS || '';

const host = (URL.split('://')[1] || '').split(':')[0];
console.log('── SAFE MQTT test ──────────────────────────');
console.log('URL scheme :', URL.split('://')[0] || '(none)');
console.log('Host       :', host ? host.replace(/^[^.]+/, '***') : '(none)');
console.log('Port       :', (URL.match(/:(\d+)/) || [])[1] || '(none)');
console.log('Username   :', USER ? USER.slice(0, 2) + '***(' + USER.length + ' chars)' : '(EMPTY!)');
console.log('Password   :', PASS ? '***(' + PASS.length + ' chars)' : '(EMPTY!)');
console.log('────────────────────────────────────────────');
console.log('Connecting…\n');

const client = mqtt.connect(URL, {
  username: USER, password: PASS,
  clientId: 'safe-test-' + Math.random().toString(16).slice(2, 8),
  reconnectPeriod: 0,          // no auto-retry — one clean attempt
  connectTimeout: 15000,
  clean: true,
});

client.on('connect', () => {
  console.log('✅ CONNECTED — credentials are VALID and the cluster is running.');
  console.log('   The problem is elsewhere (e.g. subscribe/topics), not auth.');
  client.end(true);
  process.exit(0);
});

client.on('error', (e) => {
  console.log('❌ FAILED:', e.message);
  if (/not authorized|bad user|4|5/i.test(e.message)) {
    console.log('   → Auth rejected. Fix in HiveMQ Cloud console:');
    console.log('     1) Confirm the cluster is RUNNING (free clusters get paused/deleted when idle).');
    console.log('     2) Access Management → Credentials → verify/reset the username + password.');
    console.log('     3) Update MQTT_USER / MQTT_PASS in server/.env to match exactly, then re-run.');
  } else {
    console.log('   → Looks like a network/DNS/TLS issue, not credentials.');
  }
  client.end(true);
  process.exit(1);
});

client.on('offline', () => { /* ignore */ });
setTimeout(() => { console.log('⏱  Timed out — no response from broker.'); process.exit(1); }, 16000);

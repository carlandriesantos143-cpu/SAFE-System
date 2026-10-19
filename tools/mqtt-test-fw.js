// tools/mqtt-test-fw.js — test the ESP32 FIRMWARE's MQTT credential (from config.h)
// against HiveMQ, to see if ANY credential still works on the cluster.
// Run:  node tools/mqtt-test-fw.js       (secrets stay hidden)
const fs = require('fs');
const path = require('path');
const REPO = path.resolve(__dirname, '..');
const mqtt = require('mqtt');

const cfg = fs.readFileSync(path.join(REPO, 'firmware', 'include', 'config.h'), 'utf8');
const g = (re) => { const m = cfg.match(re); return m ? m[1] : ''; };
const host = g(/#define\s+MQTT_BROKER_IP\s+"([^"]*)"/);
const port = g(/#define\s+MQTT_BROKER_PORT\s+(\d+)/) || '8883';
const user = g(/#define\s+MQTT_USER\s+"([^"]*)"/);
const pass = g(/#define\s+MQTT_PASSWORD\s+"([^"]*)"/);
const url  = `mqtts://${host}:${port}`;

console.log('── Testing the ESP32 firmware credential (config.h) ──');
console.log('Host    :', host ? host.replace(/^[^.]+/, '***') : '(none)');
console.log('Port    :', port);
console.log('Username:', user ? user.slice(0, 2) + '***(' + user.length + ' chars)' : '(EMPTY!)');
console.log('Password:', pass ? '***(' + pass.length + ' chars)' : '(EMPTY!)');
console.log('Connecting…\n');

const client = mqtt.connect(url, {
  username: user, password: pass,
  clientId: 'safe-fwtest-' + Math.random().toString(16).slice(2, 8),
  reconnectPeriod: 0, connectTimeout: 15000, clean: true,
});
client.on('connect', () => {
  console.log('✅ CONNECTED with the firmware credential.');
  console.log('   → The cluster + this credential are VALID. Fix = point server/.env');
  console.log('     MQTT_USER / MQTT_PASS to this SAME credential (or create one for the server).');
  client.end(true); process.exit(0);
});
client.on('error', (e) => {
  console.log('❌ FAILED:', e.message);
  console.log('   → Even the ESP32 credential is rejected → the cluster credentials are');
  console.log('     gone/changed (or the cluster was reset). Recreate a credential in the');
  console.log('     HiveMQ Cloud console, then update BOTH server/.env and firmware/include/config.h.');
  client.end(true); process.exit(1);
});
setTimeout(() => { console.log('⏱  Timed out.'); process.exit(1); }, 16000);

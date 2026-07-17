const sqlite3 = require('C:/Users/carla/AppData/Roaming/npm/node_modules/node-red-node-sqlite/node_modules/sqlite3');
const db = new sqlite3.Database('C:/SAFE/safe_data.db');
db.serialize(() => {
  db.run('CREATE TABLE IF NOT EXISTS sensor_readings (id INTEGER PRIMARY KEY AUTOINCREMENT, timestamp TEXT, x_ms2 REAL, y_ms2 REAL, z_ms2 REAL, mode TEXT)');
  db.run('CREATE TABLE IF NOT EXISTS earthquake_events (id INTEGER PRIMARY KEY AUTOINCREMENT, timestamp TEXT, peak_x REAL, peak_y REAL, peak_z REAL, duration_s REAL, event_num INTEGER)');
  db.run('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)');
  db.run('INSERT OR IGNORE INTO settings VALUES ("threshold", "1.5")');
  db.run('INSERT OR IGNORE INTO settings VALUES ("confirm_samples", "3")');
  db.run('INSERT OR IGNORE INTO settings VALUES ("alert_duration", "5")');
  console.log('Tables created successfully!');
});
db.close();

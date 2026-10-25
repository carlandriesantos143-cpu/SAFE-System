const s = require('sqlite3');
const path = require('path');
const db = new s.Database(path.join(__dirname, '..', 'safe_data.db'));
db.run("DELETE FROM settings WHERE key LIKE 'fcm_token_%' OR key LIKE 'fcmowner_%'", function (e) {
  console.log(e || `Deleted ${this.changes} tokens`);
  db.close();
});
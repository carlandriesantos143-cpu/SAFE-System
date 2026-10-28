/**
 * @file routes/index.js
 * @description The complete API route table, in the same order as the original if-chain in api.js.
 *
 * To add an endpoint: add a handler + table entry in the matching routes/*.routes.js file, and if it
 * is public or needs a non-default role, update middleware/gate.js (PUBLIC lists) and middleware/rbac.js.
 */
module.exports = [
  ...require('./auth.routes'),          // /api/auth/login, /api/auth/change, /api/auth/profile/password
  ...require('./users.routes'),         // /api/auth/users[/:username]
  ...require('./system.routes'),        // /api/heartbeat, /api/overview, /api/sensor/*, /api/diagnostics
  ...require('./events.routes'),        // /api/events, /api/events/stats
  ...require('./drills.routes'),        // /api/drills (drill history, read-only)
  ...require('./settings.routes'),      // /api/settings
  ...require('./commands.routes'),      // /api/cmd/*
  ...require('./fcm.routes'),           // /api/fcm/register, /api/fcm/notify
  ...require('./pwa-auth.routes'),      // /api/pwa/auth/mode|claim|logout, /api/admin/auth-mode, /api/pwa/register
  ...require('./pwa-sso.routes'),       // /api/pwa/auth/google
  ...require('./occupants.routes'),     // /api/pwa/occupant(s), /api/manage/occupants/:id/*, roles, departments
  ...require('./pwa-self.routes'),      // /api/pwa/forget, /api/pwa/status
  ...require('./pwa-response.routes'),  // /api/pwa/safe, /api/pwa/help
  ...require('./headcount.routes'),     // /api/pwa/headcount[/:id|/clear], /api/pwa/allclear
  ...require('./manage.routes'),        // /api/manage/building|contacts|floorplan/:floor
  ...require('./audit.routes'),         // /api/audit-log, /api/admin/purge
];

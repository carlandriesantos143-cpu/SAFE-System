/**
 * @file services/audit.service.js
 * @description Accountability trail (RA 10173): writes audit_log rows for admin actions,
 *              sign-ins, occupant enrollment/erasure and reads of personal data.
 */
const { dbRun } = require('../config/db');

/**
 * Inserts one audit_log row. Never throws: a failed audit write must not break the request.
 * @param {{username?: string, role?: string, action?: string, route?: string, method?: string, ip?: string, detail?: string}} row
 * @returns {void}
 */
function writeAudit(row) {
  dbRun("INSERT INTO audit_log (ts,username,role,action,route,method,ip,detail) VALUES (?,?,?,?,?,?,?,?)",
    [ new Date().toISOString(), row.username||'-', row.role||'-', row.action||'action',
      row.route||'-', row.method||'-', row.ip||'-', row.detail||null ]).catch(()=>{});
}
// PII-read routes worth logging (throttled so a 15s poll doesn't flood the log)
const AUDIT_READ = new Set(['/api/pwa/headcount','/api/pwa/occupants','/api/auth/users','/api/audit-log']);
const _piiSeen = new Map();
/**
 * Throttles audit rows for repeated reads of personal data (one row per user + route every 5 minutes),
 * so a dashboard polling every 15 s does not flood the log.
 * @param {string} user  Admin username.
 * @param {string} route Route being read.
 * @returns {boolean} true when this read should be logged.
 */
function shouldAuditRead(user, route) {
  const k = user + '|' + route, now = Date.now(), last = _piiSeen.get(k) || 0;
  if (now - last < 5*60*1000) return false;
  _piiSeen.set(k, now); return true;
}

module.exports = { writeAudit, AUDIT_READ, shouldAuditRead };

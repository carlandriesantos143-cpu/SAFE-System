#!/usr/bin/env node
/**
 * @file server/backfill-drills.js
 * @description One-time reconstruction of past earthquake drills into drill_log (RFC review, Option C).
 *
 * Before drill_log existed, a drill left only telemetry: sensor_readings rows with mode = 'DRILL' (kept 30 days)
 * and, for dashboard drills, a POST /api/cmd/drill row in audit_log. This script rebuilds one drill_log row per
 * drill session from that trace and flags it is_reconstructed = 1 (shown as "Reconstructed from telemetry").
 *
 * Reconstruction rules
 * - Session = consecutive DRILL samples; two runs less than MERGE_GAP_S apart are one session (a single stray
 *   sample between them is a mode-flag glitch, not a new drill). Start / end = first / last DRILL sample.
 * - source = 'dashboard' + initiated_by when an audited POST /api/cmd/drill falls within 15 s before (or 2 s
 *   after) the start; otherwise 'node button'.
 * - allclear_at = first audited POST /api/pwa/allclear after the start and before the next session (max 6 h).
 * - Headcount counts stay NULL: the roll call was wiped at each All-Clear and cannot be recovered.
 * - Idempotent: a session that overlaps an existing drill_log row (live or reconstructed) is skipped.
 *
 * Run it on the machine that runs the SAFE server: sensor_readings timestamps are that machine's local time
 * and are converted to UTC with SQLite's 'utc' modifier (the machine's timezone).
 *
 * Usage
 *   node server/backfill-drills.js          dry run: prints what would be inserted, writes nothing
 *   node server/backfill-drills.js --apply  inserts the sessions in one transaction
 */
const { dbAll, dbRun } = require('./config/db');
const { ensureDrillLog } = require('./services/drill.service');

const APPLY = process.argv.includes('--apply');
const MERGE_GAP_S = 5;
const CMD_BEFORE_MS = 15000, CMD_AFTER_MS = 2000;
const ALLCLEAR_MAX_MS = 6 * 3600 * 1000;

const ms = iso => Date.parse(iso);

/** @returns {Promise<{start: string, end: string, samples: number}[]>} DRILL sessions, oldest first (UTC ISO). */
async function sessions() {
  const rows = await dbAll(
    `SELECT id, strftime('%Y-%m-%dT%H:%M:%fZ', timestamp, 'utc') AS t
       FROM sensor_readings WHERE mode = 'DRILL' AND timestamp IS NOT NULL ORDER BY id`);
  const runs = [];
  let cur = null, prevId = null;
  for (const r of rows) {
    if (!r.t) continue;
    if (cur && r.id === prevId + 1) { cur.end = r.t; cur.samples++; }
    else { cur = { start: r.t, end: r.t, samples: 1 }; runs.push(cur); }
    prevId = r.id;
  }
  const merged = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last && ms(r.start) - ms(last.end) <= MERGE_GAP_S * 1000) { last.end = r.end; last.samples += r.samples; }
    else merged.push({ ...r });
  }
  return merged;
}

/** Main: plan, print, and (with --apply) insert. */
async function main() {
  await ensureDrillLog();
  const all = await sessions();
  const cmds = await dbAll(`SELECT ts, username FROM audit_log WHERE route = '/api/cmd/drill' AND method = 'POST' ORDER BY ts`);
  const clears = await dbAll(`SELECT ts FROM audit_log WHERE route = '/api/pwa/allclear' AND method = 'POST' ORDER BY ts`);
  const existing = await dbAll('SELECT started_at, ended_at FROM drill_log');

  const plan = [];
  all.forEach((s, i) => {
    const start = ms(s.start), end = ms(s.end);
    const overlap = existing.some(e => ms(e.started_at) <= end + MERGE_GAP_S * 1000 &&
      ms(e.ended_at || e.started_at) >= start - MERGE_GAP_S * 1000);
    const cmd = cmds.filter(c => ms(c.ts) >= start - CMD_BEFORE_MS && ms(c.ts) <= start + CMD_AFTER_MS).pop();
    const next = all[i + 1] ? ms(all[i + 1].start) : Infinity;
    const clear = clears.find(c => ms(c.ts) > start && ms(c.ts) < Math.min(next, start + ALLCLEAR_MAX_MS));
    plan.push({
      started_at: s.start, ended_at: s.end, duration_s: Math.round((end - start) / 100) / 10, samples: s.samples,
      source: cmd ? 'dashboard' : 'node button', initiated_by: cmd ? cmd.username : null,
      allclear_at: clear ? clear.ts : null, skip: overlap,
    });
  });

  console.log(`[BACKFILL] ${all.length} drill session(s) found in sensor_readings (DRILL samples merged within ${MERGE_GAP_S} s)`);
  console.table(plan.map(p => ({
    start_utc: p.started_at, end_utc: p.ended_at, dur_s: p.duration_s, samples: p.samples, source: p.source,
    by: p.initiated_by || '', allclear_utc: p.allclear_at || '', note: p.skip ? 'already logged → skip' : (p.duration_s < 2 ? 'under 2 s' : ''),
  })));
  const todo = plan.filter(p => !p.skip);
  if (!APPLY) { console.log(`[BACKFILL] Dry run: ${todo.length} row(s) would be inserted. Re-run with --apply to write them.`); return; }
  if (!todo.length) { console.log('[BACKFILL] Nothing to insert.'); return; }

  await dbRun('BEGIN IMMEDIATE');
  try {
    for (const p of todo) {
      await dbRun(
        `INSERT INTO drill_log (started_at, ended_at, duration_s, source, initiated_by, allclear_at, is_reconstructed)
         VALUES (?, ?, ?, ?, ?, ?, 1)`,
        [p.started_at, p.ended_at, p.duration_s, p.source, p.initiated_by, p.allclear_at]);
    }
    await dbRun('COMMIT');
  } catch (e) { await dbRun('ROLLBACK').catch(() => {}); throw e; }
  console.log(`[BACKFILL] Inserted ${todo.length} reconstructed drill(s) (is_reconstructed = 1).`);
}

main().then(() => process.exit(0)).catch(e => { console.error('[BACKFILL] Failed:', e.message); process.exit(1); });

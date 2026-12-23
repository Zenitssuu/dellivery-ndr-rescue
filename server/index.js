import express from 'express';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import cron from 'node-cron';
import { migrate } from './db/migrate.js';
import { query } from './db/index.js';
import { mainTenant, clientFor } from './tms/tenants.js';
import { pollTick } from './tms/ingest.js';
import { retryPendingWrites } from './tms/writes.js';
import { evalRouter } from './routes/eval.js';
import { runReminders, reconcileWritingConversations } from './agent/jobs.js';

const app = express();
app.use(express.json({ limit: '200kb' }));

app.use('/api/eval', evalRouter);

app.get('/healthz', async (_req, res) => {
  try {
    await query('SELECT 1');
    res.json({ ok: true });
  } catch (err) {
    res.status(503).json({ ok: false, error: err.message });
  }
});

app.get('/api/status', async (_req, res) => {
  const { rows: poll } = await query('SELECT tenant_id, last_run_at, last_ok_at, last_error, ndrs_seen FROM poll_state');
  const { rows: [counts] } = await query(`SELECT (SELECT count(*) FROM ndr)::int AS ndrs, (SELECT count(*) FROM conversation)::int AS conversations,
                                                 (SELECT count(*) FROM tms_write WHERE status='pending')::int AS pending_writes`);
  res.json({ poll, ...counts });
});

// Serve the built React app (web/dist) when present.
const webDist = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'dist');
if (existsSync(webDist)) {
  app.use(express.static(webDist));
  app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(webDist, 'index.html')));
}

app.use((err, _req, res, _next) => {
  console.error('unhandled', err.message);
  res.status(500).json({ error: 'internal_error' });
});

async function startJobs() {
  if (process.env.JOBS_ENABLED === 'false') return;
  const client = await mainTenant();
  if (!client) { console.warn('TMS_API_KEY not set: poller disabled'); return; }
  let polling = false;
  cron.schedule('* * * * *', async () => {
    if (polling) return; // never overlap ticks
    polling = true;
    try {
      const r = await pollTick(client);
      if (r.fresh) console.log(`poll: ${r.fresh} new NDRs (seen ${r.seen}, next page ${r.nextPage})`);
    } catch (err) {
      console.warn('poll failed:', err.message);
    } finally {
      polling = false;
    }
  });
  cron.schedule('*/2 * * * *', async () => {
    try {
      await retryPendingWrites({ clientFor });
      await reconcileWritingConversations();
    } catch (e) { console.warn('write retry failed:', e.message); }
  });
  cron.schedule('* * * * *', () => runReminders().catch((e) => console.warn('reminders failed:', e.message)));
}

const port = Number(process.env.PORT || 3000);
await migrate({ log: (m) => console.log(m) });
app.listen(port, () => console.log(`ndr-rescue listening on :${port}`));
startJobs().catch((e) => console.error('jobs failed to start', e));

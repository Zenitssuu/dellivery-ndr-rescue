// Live smoke test against the TMS sandbox: poll one tick, create a fresh NDR, write a re-attempt twice
// through the ledger, and check the TMS booked it exactly once.
// Usage: node --env-file=.env server/scripts/smoke-tms.js
import { mainTenant } from '../tms/tenants.js';
import { pollTick } from '../tms/ingest.js';
import { performWrite } from '../tms/writes.js';
import { getTimeline } from '../lib/timeline.js';
import { closePool } from '../db/index.js';
import { nextValidDates } from '../lib/dates.js';

const client = await mainTenant();
const t0 = Date.now();
const tick = await pollTick(client, { pagesPerTick: 2 });
console.log('poll tick:', tick, `${Date.now() - t0}ms`);

const ndr = await client.createSandboxNdr({ reason_code: 'CUSTOMER_NOT_REACHABLE', language: 'en', customer_name: 'Smoke Test' });
console.log('sandbox NDR:', ndr.awb);
const [date] = nextValidDates();
const payload = { date, slot: 'afternoon', note: 'smoke test' };
const a = await performWrite({ client, awb: ndr.awb, action: 'reattempt', payload });
const b = await performWrite({ client, awb: ndr.awb, action: 'reattempt', payload });
console.log('write 1:', { ok: a.ok, deduped: a.deduped }, 'write 2:', { ok: b.ok, deduped: b.deduped });

const shipment = await client.getShipment(ndr.awb);
const booked = shipment.timeline.filter((e) => e.event === 'REATTEMPT_SCHEDULED').length;
console.log('TMS next_attempt:', shipment.next_attempt, '| REATTEMPT_SCHEDULED events in TMS:', booked);
console.log('our timeline:', (await getTimeline({ tenantId: client.tenantId, awb: ndr.awb })).map((e) => e.type));
console.log('client stats:', client.stats);
await closePool();
if (booked !== 1) { console.error('FAIL: expected exactly one booking'); process.exit(1); }
console.log('PASS');

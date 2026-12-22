// Tenants = TMS API keys we act for. The main pilot tenant comes from env; the eval hook may hand us
// other keys at runtime, which we register on first use.
import { query } from '../db/index.js';
import { TmsClient, tenantIdForKey } from './client.js';

const clients = new Map();

export async function registerTenant({ apiKey, tenantId, label }) {
  const id = tenantId || tenantIdForKey(apiKey);
  await query(
    `INSERT INTO tenant (id, api_key, label) VALUES ($1,$2,$3)
     ON CONFLICT (api_key) DO UPDATE SET label = COALESCE(EXCLUDED.label, tenant.label)`,
    [id, apiKey, label || null],
  );
  const { rows: [row] } = await query('SELECT id FROM tenant WHERE api_key=$1', [apiKey]);
  return row.id;
}

export async function clientForKey(apiKey, { label } = {}) {
  const tenantId = await registerTenant({ apiKey, label });
  return clientFor(tenantId);
}

export async function clientFor(tenantId) {
  if (clients.has(tenantId)) return clients.get(tenantId);
  const { rows: [row] } = await query('SELECT id, api_key FROM tenant WHERE id=$1', [tenantId]);
  if (!row) return null;
  const c = new TmsClient({ apiKey: row.api_key, tenantId: row.id, logger: console });
  clients.set(tenantId, c);
  return c;
}

export async function mainTenant() {
  const apiKey = process.env.TMS_API_KEY;
  if (!apiKey) return null;
  const tenantId = await registerTenant({ apiKey, tenantId: process.env.TMS_TENANT_ID, label: 'pilot' });
  return clientFor(tenantId);
}

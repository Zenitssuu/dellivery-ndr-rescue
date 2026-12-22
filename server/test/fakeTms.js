// In-memory TMS that misbehaves the way the real sandbox does:
// random 500s, 429 + Retry-After, and "lost responses" (the write is applied, then the reply is a 500).
export function createFakeTms({ ndrCount = 120, fail500 = 0, loseResponse = 0, rateLimitEvery = 0, rng = mulberry32(7) } = {}) {
  const ndrs = Array.from({ length: ndrCount }, (_, i) => ({
    ndr_id: `NDR${String(i + 1).padStart(5, '0')}`,
    awb: `AWB${100000 + i}`,
    reason_code: 'CUSTOMER_NOT_REACHABLE',
    status: 'open',
  }));
  const shipments = new Map(ndrs.map((n) => [n.awb, { awb: n.awb, status: 'NDR', next_attempt: null, payment_mode: 'COD', opted_out: false, address: { line1: 'x', pincode: '400013' }, timeline: [] }]));
  const seenKeys = new Map();
  const bookings = new Map(); // awb -> number of reattempts applied
  let calls = 0;

  const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

  async function fetchImpl(url, init = {}) {
    calls++;
    const u = new URL(url);
    const method = init.method || 'GET';
    if (rateLimitEvery && calls % rateLimitEvery === 0) return json(429, { error: { code: 'RATE_LIMITED', message: 'slow down' } }, { 'retry-after': '2' });
    if (rng() < fail500) return json(500, { error: { code: 'INTERNAL', message: 'Upstream timeout' } });

    if (method === 'GET' && u.pathname === '/v1/ndr') {
      const page = Number(u.searchParams.get('page') || 1);
      const per = Number(u.searchParams.get('per_page') || 50);
      const slice = ndrs.slice((page - 1) * per, page * per);
      return json(200, { data: slice, page, per_page: per, total: ndrs.length, next_page: page * per < ndrs.length ? page + 1 : null });
    }
    const m = u.pathname.match(/^\/v1\/shipments\/([^/]+)(?:\/([a-z-]+))?$/);
    if (m && method === 'GET') return shipments.has(m[1]) ? json(200, shipments.get(m[1])) : json(404, { error: { code: 'NOT_FOUND' } });
    if (m && method === 'POST') {
      const [, awb, action] = m;
      const s = shipments.get(awb);
      if (!s) return json(404, { error: { code: 'NOT_FOUND' } });
      const key = init.headers?.['Idempotency-Key'];
      if (key && seenKeys.has(key)) return json(200, seenKeys.get(key), { 'idempotent-replay': 'true' });
      const body = JSON.parse(init.body || '{}');
      if (action === 'reattempt') {
        if (body.date === 'bad') return json(422, { error: { code: 'BAD_DATE', message: 'bad date' } });
        s.status = 'REATTEMPT_SCHEDULED';
        s.next_attempt = { date: body.date, slot: body.slot };
        bookings.set(awb, (bookings.get(awb) || 0) + 1);
      }
      if (action === 'opt-out') s.opted_out = true;
      if (key) seenKeys.set(key, { ...s });
      if (rng() < loseResponse) return json(500, { error: { code: 'INTERNAL', message: 'response lost' } });
      return json(200, { ...s });
    }
    return json(404, { error: { code: 'NOT_FOUND' } });
  }

  return { fetchImpl, bookings, shipments, get calls() { return calls; } };
}

export function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

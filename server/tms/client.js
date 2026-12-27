// Client for Dellivery's TMS sandbox.
// - rate limited per key (sliding window, 28/min)
// - retries 5xx, 429 (honours Retry-After), timeouts and network errors with exponential backoff + jitter
// - every write carries a deterministic Idempotency-Key, so a retry after a lost response never double-books
// - pagination helper that walks next_page until null
import { createHash } from 'node:crypto';
import { limiterFor, defaultSleep } from './rateLimiter.js';

export class TmsError extends Error {
  constructor(message, { status, code, body, retryable = false } = {}) {
    super(message);
    this.name = 'TmsError';
    this.status = status;
    this.code = code;
    this.body = body;
    this.retryable = retryable;
  }
}

const WRITE_PATHS = {
  reattempt: 'reattempt',
  address: 'address',
  payment_mode: 'payment-mode',
  rto: 'rto',
  opt_out: 'opt-out',
};

export function stableStringify(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(',')}}`;
}

// Same logical write => same key, however many times we retry or restart.
export function idempotencyKey({ tenantId, awb, action, payload }) {
  const h = createHash('sha256').update(`${tenantId}|${awb}|${action}|${stableStringify(payload)}`).digest('hex');
  return `ndr-${action}-${h.slice(0, 32)}`;
}

export function tenantIdForKey(apiKey) {
  return `k${createHash('sha256').update(apiKey).digest('hex').slice(0, 11)}`;
}

export class TmsClient {
  constructor({
    baseUrl = process.env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net',
    apiKey,
    tenantId,
    fetchImpl = globalThis.fetch,
    sleep = defaultSleep,
    random = Math.random,
    maxAttempts = 7,
    baseDelayMs = 400,
    maxDelayMs = 8_000,
    timeoutMs = 15_000,
    limiter,
    logger = null,
  } = {}) {
    if (!apiKey) throw new Error('TmsClient needs an apiKey');
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.apiKey = apiKey;
    this.tenantId = tenantId || tenantIdForKey(apiKey);
    this.fetch = fetchImpl;
    this.sleep = sleep;
    this.random = random;
    this.maxAttempts = maxAttempts;
    this.baseDelayMs = baseDelayMs;
    this.maxDelayMs = maxDelayMs;
    this.timeoutMs = timeoutMs;
    this.limiter = limiter || limiterFor(apiKey, { sleep });
    this.logger = logger;
    this.stats = { requests: 0, retries: 0, rateLimited: 0, serverErrors: 0 };
  }

  backoff(attempt) {
    const exp = Math.min(this.maxDelayMs, this.baseDelayMs * 2 ** (attempt - 1));
    return Math.round(exp / 2 + this.random() * (exp / 2)); // "equal jitter"
  }

  async request(method, path, { body, idempotencyKey: key } = {}) {
    const url = `${this.baseUrl}${path}`;
    const headers = { Authorization: `Bearer ${this.apiKey}`, Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (key) headers['Idempotency-Key'] = key;
    // POSTs are only safe to retry when they carry an idempotency key.
    const retrySafe = method === 'GET' || Boolean(key);

    let lastErr;
    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      await this.limiter.take();
      this.stats.requests++;
      let res;
      try {
        res = await this.fetch(url, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (err) {
        // Timeout or connection reset: the write may or may not have landed. Safe to retry only with a key.
        lastErr = new TmsError(`network error: ${err.message}`, { retryable: true });
        if (!retrySafe) throw lastErr;
        this.log('warn', 'tms network error, retrying', { method, path, attempt });
        this.stats.retries++;
        await this.sleep(this.backoff(attempt));
        continue;
      }

      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }

      if (res.ok) {
        return { status: res.status, data, replay: res.headers.get('idempotent-replay') === 'true' };
      }

      const code = data?.error?.code;
      const message = data?.error?.message || `HTTP ${res.status}`;

      if (res.status === 429) {
        this.stats.rateLimited++;
        const ra = Number(res.headers.get('retry-after'));
        const waitMs = Number.isFinite(ra) && ra > 0 ? ra * 1000 : this.backoff(attempt);
        this.limiter.pauseFor?.(waitMs);
        lastErr = new TmsError(message, { status: 429, code, body: data, retryable: true });
        this.stats.retries++;
        this.log('warn', 'tms rate limited', { path, waitMs });
        await this.sleep(waitMs);
        continue;
      }

      if (res.status >= 500) {
        this.stats.serverErrors++;
        lastErr = new TmsError(message, { status: res.status, code, body: data, retryable: true });
        if (!retrySafe) throw lastErr;
        this.stats.retries++;
        this.log('warn', 'tms 5xx, retrying', { method, path, status: res.status, attempt });
        await this.sleep(this.backoff(attempt));
        continue;
      }

      // 4xx (bad date, bad pincode, 404...) is a real answer: don't retry.
      throw new TmsError(message, { status: res.status, code, body: data, retryable: false });
    }
    throw lastErr || new TmsError('TMS request failed');
  }

  log(level, msg, meta) {
    // A pincode lookup carries the pincode in its path; keep it out of the logs.
    this.logger?.[level]?.(msg, meta?.path ? { ...meta, path: meta.path.replace(/pincodes\/.*/, 'pincodes/<PIN>') } : meta);
  }

  // ---------- reads ----------
  async listNdrPage({ status = 'open', page = 1, perPage = 50 } = {}) {
    const { data } = await this.request('GET', `/v1/ndr?status=${encodeURIComponent(status)}&page=${page}&per_page=${perPage}`);
    return data; // { data: [...], page, per_page, total, next_page }
  }

  async *iterNdrs({ status = 'open', perPage = 50, startPage = 1 } = {}) {
    let page = startPage;
    while (page) {
      const res = await this.listNdrPage({ status, page, perPage });
      for (const ndr of res.data || []) yield ndr;
      page = res.next_page ?? null;
    }
  }

  async getNdrByAwb(awb) {
    const { data } = await this.request('GET', `/v1/ndr?awb=${encodeURIComponent(awb)}`);
    return data?.data?.[0] || null;
  }

  async getShipment(awb) {
    const { data } = await this.request('GET', `/v1/shipments/${encodeURIComponent(awb)}`);
    return data;
  }

  async checkPincode(pincode) {
    try {
      const { data } = await this.request('GET', `/v1/pincodes/${encodeURIComponent(pincode)}`);
      return data; // { pincode, valid, serviceable }
    } catch (err) {
      if (err.status === 404 || err.status === 422) return { pincode, valid: false, serviceable: false };
      throw err;
    }
  }

  // ---------- writes ----------
  // Low-level: performs one logical write with a deterministic key. Callers that need a durable
  // ledger (so restarts also reuse the key) should go through tms/writes.js.
  async write(action, awb, payload = {}, { key } = {}) {
    const seg = WRITE_PATHS[action];
    if (!seg) throw new Error(`unknown TMS write action: ${action}`);
    const idemKey = key || idempotencyKey({ tenantId: this.tenantId, awb, action, payload });
    const res = await this.request('POST', `/v1/shipments/${encodeURIComponent(awb)}/${seg}`, { body: payload, idempotencyKey: idemKey });
    return { ...res, idempotencyKey: idemKey };
  }

  reattempt(awb, { date, slot, note }) { return this.write('reattempt', awb, { date, slot, note }); }
  updateAddress(awb, { line1, landmark, city, pincode }) { return this.write('address', awb, { line1, landmark, city, pincode }); }
  switchToPrepaid(awb) { return this.write('payment_mode', awb, { mode: 'prepaid' }); }
  markRto(awb, { reason }) { return this.write('rto', awb, { reason }); }
  optOut(awb) { return this.write('opt_out', awb, {}); }

  // ---------- sandbox helpers ----------
  async createSandboxNdr({ reason_code, language, customer_name }) {
    const { data } = await this.request('POST', '/v1/sandbox/ndr', {
      body: { reason_code, language, customer_name },
      idempotencyKey: `sandbox-${Date.now()}-${Math.floor(this.random() * 1e9)}`,
    });
    return data;
  }
}

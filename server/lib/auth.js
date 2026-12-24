// Minimal ops auth: users from OPS_USERS ("email:password,email2:password2"), stateless HMAC session
// tokens (12 h). Demo credentials are listed in the README as the brief asks for test logins.
import { createHmac, timingSafeEqual, randomBytes } from 'node:crypto';

const SECRET = process.env.SESSION_SECRET || randomBytes(32).toString('hex');
const TTL_MS = 12 * 60 * 60 * 1000;

function users() {
  const raw = process.env.OPS_USERS || 'ops@dellivery.test:rescue-demo-2026';
  return new Map(raw.split(',').map((p) => p.trim()).filter(Boolean).map((p) => {
    const i = p.indexOf(':');
    return [p.slice(0, i).toLowerCase(), p.slice(i + 1)];
  }));
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

const sign = (payload) => createHmac('sha256', SECRET).update(payload).digest('base64url');

export function login(email, password) {
  const want = users().get(String(email || '').toLowerCase());
  if (!want || !safeEqual(want, password || '')) return null;
  const payload = Buffer.from(JSON.stringify({ sub: String(email).toLowerCase(), exp: Date.now() + TTL_MS })).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

export function verify(token) {
  if (!token || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  if (!safeEqual(sig, sign(payload))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return data.exp > Date.now() ? data : null;
  } catch {
    return null;
  }
}

export function requireOps(req, res, next) {
  const h = req.get('authorization') || '';
  const user = verify(h.startsWith('Bearer ') ? h.slice(7) : null);
  if (!user) return res.status(401).json({ error: 'unauthorized' });
  req.user = user;
  next();
}

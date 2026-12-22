import pg from 'pg';

let pool;

export function getPool() {
  if (!pool) {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
    pool = new pg.Pool({ connectionString: pgUrl(process.env.DATABASE_URL), max: 5, idleTimeoutMillis: 30_000 });
  }
  return pool;
}

// Neon URLs say sslmode=require; ask pg for full certificate verification explicitly.
export function pgUrl(url) {
  return url.replace(/sslmode=(require|prefer|verify-ca)/, 'sslmode=verify-full');
}

export async function query(text, params) {
  return getPool().query(text, params);
}

export async function closePool() {
  if (pool) await pool.end();
  pool = undefined;
}

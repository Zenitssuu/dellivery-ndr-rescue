// PII masking for anything that leaves our system for a third-party model, and for logs.
// Masked: customer name, phone numbers, emails, any run of 3+ digits, and addresses: the one on file,
// the one being confirmed, and whatever the customer is typing (see addressMask.js). The LLM sees tokens
// like <NUM_1> or <ADDR_1> and must copy them back verbatim; we unmask its output locally.
import { hideAddress, isAddressMessage } from './addressMask.js';

const PHONE = /(?:\+?91[\s-]?)?(?<!\d)[6-9]\d{9}(?!\d)/g;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
const DIGITS = /(?<![<\w])\d{3,}(?![\w>])/g;

export class Masker {
  constructor({ name, phone, addressLine, addressParts = [] } = {}) {
    this.map = new Map(); // token -> original
    this.rev = new Map(); // original -> token
    this.counters = {};
    this.known = [];
    if (name) for (const part of String(name).split(/\s+/).filter((p) => p.length > 2)) this.known.push([part, 'NAME']);
    if (addressLine) this.known.push([addressLine, 'ADDRESS_ON_FILE']);
    if (phone) this.known.push([String(phone), 'PHONE']);
    const parts = [...new Set(addressParts.filter((p) => p && String(p).trim().length > 1).map(String))];
    for (const p of parts.sort((a, b) => b.length - a.length)) this.known.push([p, 'ADDR']);
  }

  token(kind, original) {
    if (this.rev.has(original)) return this.rev.get(original);
    this.counters[kind] = (this.counters[kind] || 0) + 1;
    const t = `<${kind}_${this.counters[kind]}>`;
    this.map.set(t, original);
    this.rev.set(original, t);
    return t;
  }

  mask(text, { address = false } = {}) {
    if (!text) return text;
    let out = String(text);
    for (const [value, kind] of this.known) {
      // Skip tokens already placed, so a landmark called "NUM" can't corrupt <NUM_1>.
      const re = new RegExp(`<[A-Z_]+_\\d+>|${escapeRe(value)}`, 'gi');
      out = out.replace(re, (m) => (/^<[A-Z_]+_\d+>$/.test(m) ? m : this.token(kind, m)));
    }
    out = out.replace(EMAIL, (m) => this.token('EMAIL', m));
    out = out.replace(PHONE, (m) => this.token('PHONE', m));
    if (address) out = hideAddress(out, (kind, m) => this.token(kind, m));
    out = out.replace(DIGITS, (m) => this.token('NUM', m));
    return out;
  }

  unmask(text) {
    if (text == null) return text;
    return String(text).replace(/<([A-Z_]+_\d+)>/g, (m) => (this.map.has(m) ? this.map.get(m) : m));
  }

  unmaskDeep(v) {
    if (typeof v === 'string') return this.unmask(v);
    if (Array.isArray(v)) return v.map((x) => this.unmaskDeep(x));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, this.unmaskDeep(x)]));
    return v;
  }
}

// One-way masking for log lines (no reverse map kept).
export function maskForLog(text, { address } = {}) {
  if (!text) return text;
  let out = String(text).replace(EMAIL, '<EMAIL_0>').replace(PHONE, '<PHONE_0>');
  if (address ?? isAddressMessage(text)) out = hideAddress(out, (kind) => `<${kind}_0>`);
  return out.replace(DIGITS, '<NUM>').replace(/<([A-Z]+)_0>/g, '<$1>');
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

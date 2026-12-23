// PII masking for anything that leaves our system for a third-party model, and for logs.
// Masked: customer name, phone numbers, emails, any run of 3+ digits (pincodes, house/flat numbers,
// order amounts), and the address we already hold. The LLM sees tokens like <NUM_1> and must copy
// them back verbatim; we unmask its output locally.
//
// Trade-off (documented in ARCHITECTURE.md): street names without numbers ("Shanti Apartments") stay
// visible so the model can tell a landmark from a street. Without the house number, pincode, name or
// phone they don't identify a person.

const PHONE = /(?:\+?91[\s-]?)?(?<!\d)[6-9]\d{9}(?!\d)/g;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
const DIGITS = /(?<![<\w])\d{3,}(?![\w>])/g;

export class Masker {
  constructor({ name, phone, addressLine } = {}) {
    this.map = new Map(); // token -> original
    this.rev = new Map(); // original -> token
    this.counters = {};
    this.known = [];
    if (name) for (const part of String(name).split(/\s+/).filter((p) => p.length > 2)) this.known.push([part, 'NAME']);
    if (addressLine) this.known.push([addressLine, 'ADDRESS_ON_FILE']);
    if (phone) this.known.push([String(phone), 'PHONE']);
  }

  token(kind, original) {
    if (this.rev.has(original)) return this.rev.get(original);
    this.counters[kind] = (this.counters[kind] || 0) + 1;
    const t = `<${kind}_${this.counters[kind]}>`;
    this.map.set(t, original);
    this.rev.set(original, t);
    return t;
  }

  mask(text) {
    if (!text) return text;
    let out = String(text);
    for (const [value, kind] of this.known) {
      const re = new RegExp(escapeRe(value), 'gi');
      out = out.replace(re, (m) => this.token(kind, m));
    }
    out = out.replace(EMAIL, (m) => this.token('EMAIL', m));
    out = out.replace(PHONE, (m) => this.token('PHONE', m));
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
export function maskForLog(text) {
  if (!text) return text;
  return String(text).replace(EMAIL, '<EMAIL>').replace(PHONE, '<PHONE>').replace(DIGITS, '<NUM>');
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Re-attempt rules (client brief + TMS): today to 3 days ahead in IST, never Sunday,
// slots morning | afternoon | evening.
export const SLOTS = ['morning', 'afternoon', 'evening'];
const IST_OFFSET_MS = 330 * 60 * 1000;

// YYYY-MM-DD for the IST calendar day of `d`.
export function istDate(d = new Date()) {
  return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function addDays(ymd, n) {
  const t = new Date(`${ymd}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

export function isSunday(ymd) {
  return new Date(`${ymd}T00:00:00Z`).getUTCDay() === 0;
}

// Allowed dates, in order: today..today+3 (IST), Sundays removed.
export function nextValidDates(now = new Date()) {
  const today = istDate(now);
  return [0, 1, 2, 3].map((n) => addDays(today, n)).filter((d) => !isSunday(d));
}

// Resolve a day offset the customer asked for ("parso" = +2). Returns { ok, date, reason }.
export function resolveDayOffset(offset, now = new Date()) {
  if (!Number.isInteger(offset) || offset < 0) return { ok: false, reason: 'bad_offset' };
  if (offset > 3) return { ok: false, reason: 'too_far' };
  const date = addDays(istDate(now), offset);
  if (isSunday(date)) return { ok: false, reason: 'sunday', date };
  return { ok: true, date };
}

export function validateSlot({ date, slot }, now = new Date()) {
  if (!SLOTS.includes(slot)) return { ok: false, reason: 'bad_slot' };
  if (!nextValidDates(now).includes(date)) return { ok: false, reason: isSunday(date) ? 'sunday' : 'out_of_window' };
  return { ok: true };
}

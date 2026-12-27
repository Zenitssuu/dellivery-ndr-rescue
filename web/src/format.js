export const REASONS = {
  CUSTOMER_NOT_REACHABLE: 'Not reachable',
  ADDRESS_ISSUE: 'Address issue',
  FUTURE_DELIVERY_REQUESTED: 'Later delivery',
  CUSTOMER_REFUSED: 'Refused',
  COD_NOT_READY: 'COD not ready',
};
export const LANGS = { en: 'English', hi: 'Hindi', hinglish: 'Hinglish', ta: 'Tamil' };
export const STATES = {
  opened: 'Contacted', collecting: 'In conversation', confirming: 'Awaiting confirm', writing: 'Saving to TMS',
  resolved: 'Rescued', rto: 'Return confirmed', opted_out: 'Opted out', closed: 'Closed', handed_to_ops: 'Needs ops',
};
export const OUTCOMES = { reattempt: 'Re-attempt booked', address: 'Address updated', prepaid: 'Switched to prepaid', rto: 'Return to seller' };

export function ago(ts) {
  if (!ts) return '';
  const s = Math.max(0, (Date.now() - new Date(ts).getTime()) / 1000);
  if (s < 60) return `${Math.floor(s)}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
export function time(ts) {
  return new Date(ts).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
}
export function dateTime(ts) {
  return new Date(ts).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
export function outcomeLabel(o) {
  if (!o) return '';
  if (o.action === 'reattempt') return `Re-attempt ${o.date} · ${o.slot}${o.time ? ` (~${o.time})` : ''}`;
  if (o.action === 'address') return `Address → ${o.pincode}`;
  return OUTCOMES[o.action] || o.action;
}
export function pct(x) {
  return `${Math.round((x || 0) * 100)}%`;
}

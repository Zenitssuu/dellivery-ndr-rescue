// Adds newly fetched messages to the ones on screen. Two polls can overlap (the timer and the refresh
// after sending) and return the same messages, so each server id is kept once, in order. The customer's
// just-typed copy (`local`) goes away once the server has sent something newer.
export function mergeMessages(shown, fetched) {
  const byId = new Map(shown.filter((m) => !m.local).map((m) => [m.id, m]));
  const fresh = fetched.filter((m) => !byId.has(m.id));
  if (!fresh.length) return shown;
  for (const m of fresh) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

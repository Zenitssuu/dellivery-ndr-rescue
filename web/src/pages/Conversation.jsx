import { useEffect, useState, useCallback, useRef } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api.js';
import { REASONS, LANGS, STATES, time, dateTime, outcomeLabel } from '../format.js';
import OpsHeader from './OpsHeader.jsx';

function nextDates() {
  // today..+3 in IST, Sundays removed (mirrors server/lib/dates.js)
  const ist = new Date(Date.now() + 330 * 60000);
  const out = [];
  for (let i = 0; i <= 3; i++) {
    const d = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + i));
    if (d.getUTCDay() !== 0) out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

const TIMELINE_LABEL = {
  NDR_RECEIVED: 'Failed delivery received', CONTACTED: 'Customer contacted', CUSTOMER_REPLIED: 'Customer replied',
  REMINDER_SENT: 'Reminder sent', OUTCOME_CONFIRMED: 'Customer confirmed', TMS_WRITE_OK: 'Written to TMS',
  TMS_WRITE_FAILED: 'TMS write failed (will retry)', TMS_WRITE_REJECTED: 'TMS rejected write', OPTED_OUT: 'Customer opted out',
  HANDED_TO_OPS: 'Handed to ops', HUMAN_TAKEOVER: 'Human took over', RETURNED_TO_BOT: 'Returned to bot', OPS_MESSAGE: 'Ops replied',
  OPS_ACTION: 'Ops action', PINCODE_REJECTED: 'Pincode rejected', PINCODE_UNSERVICEABLE: 'Pincode not serviceable',
  NO_PROMISE_GIVEN: 'Declined discount/refund ask', REDIRECTED: 'Steered back to delivery', CLOSED: 'Closed politely',
  SKIPPED_OPTED_OUT: 'Not contacted (opted out)', OUTCOME_WRITTEN_LATE: 'Outcome saved after TMS recovered', CALL_PLACED: 'Voice call placed',
  CALL_ANSWERED: 'Call answered', CALL_ENDED: 'Call ended', CALL_FAILED: 'Call could not be placed', CALL_SKIPPED: 'No call placed',
};

function detail(t) {
  const d = t.detail || {};
  if (t.type === 'TMS_WRITE_OK') return `${d.action}${d.replay ? ' (replayed, not duplicated)' : ''}${d.verifiedByReadBack ? ' (verified by read-back)' : ''}`;
  if (t.type === 'HANDED_TO_OPS') return d.why?.replaceAll('_', ' ');
  if (t.type === 'CONTACTED') return `${d.channel} · ${LANGS[d.language] || d.language}`;
  if (t.type === 'OUTCOME_CONFIRMED') return outcomeLabel(d);
  if (t.type === 'PINCODE_REJECTED' || t.type === 'PINCODE_UNSERVICEABLE') return d.pincode;
  if (t.type === 'OPS_ACTION') return `${d.action} by ${d.by}`;
  if (t.type === 'TMS_WRITE_REJECTED') return `${d.action}: ${d.message}`;
  if (t.type === 'NDR_RECEIVED') return d.reason_code;
  if (t.type === 'CALL_PLACED') return `${d.trigger === 'no_reply' ? 'auto, no reply' : 'by ops'} · ${d.to || ''}`;
  if (t.type === 'CALL_ANSWERED') return d.via === 'browser_voice' ? 'browser phone' : 'phone';
  if (t.type === 'CALL_ENDED') return `${d.status}${d.duration_s ? ` · ${d.duration_s}s` : ''} · ${d.turns || 0} turns`;
  if (t.type === 'CALL_SKIPPED') return d.why?.replaceAll('_', ' ');
  if (t.type === 'CALL_FAILED') return d.error;
  return d.by || d.preview || '';
}

export default function Conversation() {
  const { id } = useParams();
  const [d, setD] = useState(null);
  const [text, setText] = useState('');
  const [warn, setWarn] = useState('');
  const [busy, setBusy] = useState('');
  const [tms, setTms] = useState(null);
  const [act, setAct] = useState({ action: 'reattempt', date: nextDates()[0], slot: 'morning', line1: '', landmark: '', pincode: '', city: '' });
  const [actMsg, setActMsg] = useState('');
  const bottom = useRef(null);
  const lastCount = useRef(0);

  const load = useCallback(async () => setD(await api(`/api/ops/conversations/${id}`, { ops: true })), [id]);
  useEffect(() => { load(); const t = setInterval(load, 3000); return () => clearInterval(t); }, [load]);
  useEffect(() => {
    if (d && d.messages.length !== lastCount.current) { lastCount.current = d.messages.length; bottom.current?.scrollIntoView({ block: 'end' }); }
  }, [d]);

  if (!d) return <div className="ops"><OpsHeader /><main className="ops-main"><p className="muted">Loading…</p></main></div>;
  const c = d.conversation;
  const human = c.handled_by === 'human';
  const optedOut = c.state === 'opted_out';

  async function run(label, fn) {
    setBusy(label);
    try { await fn(); await load(); } finally { setBusy(''); }
  }
  async function send(override = false) {
    try {
      await api(`/api/ops/conversations/${id}/messages`, { method: 'POST', ops: true, body: { text, override } });
      setText(''); setWarn(''); load();
    } catch (e) {
      if (e.status === 409 && e.data?.error === 'possible_promise') setWarn(e.data.message);
      else setWarn(e.message);
    }
  }
  async function doAction() {
    setActMsg('');
    const body = act.action === 'reattempt' ? { action: 'reattempt', date: act.date, slot: act.slot }
      : act.action === 'address' ? { action: 'address', line1: act.line1, landmark: act.landmark, pincode: act.pincode, city: act.city }
        : { action: act.action };
    await run('action', async () => {
      try {
        const out = await api(`/api/ops/conversations/${id}/actions`, { method: 'POST', ops: true, body });
        setActMsg(out.deduped ? 'Already written earlier: the TMS was not called twice.' : 'Written to the TMS.');
      } catch (e) { setActMsg(e.message); }
    });
  }

  return (
    <div className="ops">
      <OpsHeader />
      <main className="ops-main conv-page">
        <div className="crumbs"><Link to="/ops">← Conversations</Link></div>
        <div className="conv-grid">
          <section className="card thread-card">
            <div className="thread-head">
              <div>
                <h2>{d.ndr.customer?.name} <span className="muted mono small">{c.awb}</span></h2>
                <div className="muted small">{c.brand} · {REASONS[c.reason_code]} · {LANGS[c.language]} · {c.channel}</div>
              </div>
              <div className="thread-actions">
                <span className={`pill s-${c.state}`}>{STATES[c.state]}</span>
                {human
                  ? <button className="btn small" disabled={!!busy} onClick={() => run('release', () => api(`/api/ops/conversations/${id}/release`, { method: 'POST', ops: true }))}>Return to bot</button>
                  : <button className="btn small primary" disabled={!!busy || optedOut} onClick={() => run('takeover', () => api(`/api/ops/conversations/${id}/takeover`, { method: 'POST', ops: true }))}>Take over</button>}
                {d.voice_enabled && <button className="btn small" disabled={!!busy || human || optedOut || ['resolved', 'rto', 'closed'].includes(c.state)} title={human ? 'Return to bot first: the bot runs the call' : 'Ring the customer; the bot runs the call'}
                  onClick={() => run('call', async () => { try { await api(`/api/ops/conversations/${id}/call`, { method: 'POST', ops: true }); setActMsg('Calling the customer…'); } catch (e) { setActMsg(`Call not placed: ${e.message}`); } })}>📞 Call</button>}
                <a className="btn small ghost" href={d.chat_path} target="_blank" rel="noreferrer">Customer view ↗</a>
              </div>
            </div>
            <div className="thread">
              {d.messages.map((msg) => (
                <div key={msg.id} className={`bubble ${msg.role}`}>
                  <div className="bubble-meta">{msg.role === 'customer' ? 'Customer' : msg.role === 'ops' ? `Ops · ${msg.meta?.by || ''}` : 'Bot'}{msg.meta?.via && <span className="via"> · 📞 {msg.meta.via === 'browser_voice' ? 'browser call' : 'call'}</span>}{msg.meta?.extraction && <span className="muted"> · read as {msg.meta.extraction.intent}</span>}</div>
                  <div>{msg.text}</div>
                  <div className="bubble-time">{time(msg.created_at)}</div>
                </div>
              ))}
              <div ref={bottom} />
            </div>
            <div className="composer">
              {optedOut ? <p className="muted small">Customer opted out. No further messages can be sent.</p> : (
                <>
                  {!human && <p className="muted small">The bot is handling this chat. Sending a message takes it over.</p>}
                  <div className="composer-row">
                    <textarea rows="2" placeholder="Reply as support…" value={text} onChange={(e) => { setText(e.target.value); setWarn(''); }} />
                    <button className="btn primary" disabled={!text.trim()} onClick={() => send(false)}>Send</button>
                  </div>
                  {warn && <div className="warn-box">{warn} <button className="btn small" onClick={() => send(true)}>Send anyway</button></div>}
                </>
              )}
            </div>
          </section>

          <aside className="side">
            <div className="card">
              <h3>Shipment</h3>
              <dl className="kv">
                <dt>Item</dt><dd>{d.ndr.items?.map((i) => i.name).join(', ')} · ₹{d.ndr.cod_amount} {d.ndr.payment_mode}</dd>
                <dt>Phone</dt><dd className="mono">{d.ndr.customer?.phone}</dd>
                <dt>Address</dt><dd>{d.ndr.address?.line1}, {d.ndr.address?.city} {d.ndr.address?.pincode}</dd>
                <dt>Courier</dt><dd>{d.ndr.courier_remark} (attempt {d.ndr.attempt_no})</dd>
                <dt>Outcome</dt><dd>{c.outcome ? outcomeLabel(c.outcome) : c.pending ? `Waiting for yes: ${outcomeLabel(c.pending)}` : '–'}</dd>
                <dt>LLM</dt><dd>{d.llm.calls} calls · ₹{(d.llm.usd * 85).toFixed(3)}</dd>
              </dl>
              <button className="btn small ghost" onClick={async () => setTms(await api(`/api/ops/conversations/${id}/tms`, { ops: true }))}>Check live TMS state</button>
              {tms && <pre className="tms">{JSON.stringify({ status: tms.status, next_attempt: tms.next_attempt, address: tms.address, payment_mode: tms.payment_mode, opted_out: tms.opted_out }, null, 2)}</pre>}
            </div>

            <div className="card">
              <h3>Act for the customer</h3>
              <p className="muted small">Same idempotent write path as the bot. A double click never double-books.</p>
              <select value={act.action} onChange={(e) => setAct({ ...act, action: e.target.value })}>
                <option value="reattempt">Book re-attempt</option>
                <option value="address">Update address</option>
                <option value="prepaid">Switch to prepaid</option>
                <option value="rto">Confirm return (RTO)</option>
              </select>
              {act.action === 'reattempt' && (
                <div className="row">
                  <select value={act.date} onChange={(e) => setAct({ ...act, date: e.target.value })}>{nextDates().map((x) => <option key={x}>{x}</option>)}</select>
                  <select value={act.slot} onChange={(e) => setAct({ ...act, slot: e.target.value })}><option>morning</option><option>afternoon</option><option>evening</option></select>
                </div>
              )}
              {act.action === 'address' && (
                <>
                  <input placeholder="House/flat, street, area" value={act.line1} onChange={(e) => setAct({ ...act, line1: e.target.value })} />
                  <div className="row">
                    <input placeholder="Landmark" value={act.landmark} onChange={(e) => setAct({ ...act, landmark: e.target.value })} />
                    <input placeholder="Pincode" value={act.pincode} onChange={(e) => setAct({ ...act, pincode: e.target.value })} />
                    <input placeholder="City (optional)" value={act.city} onChange={(e) => setAct({ ...act, city: e.target.value })} />
                  </div>
                </>
              )}
              <button className="btn" disabled={busy === 'action'} onClick={doAction}>{busy === 'action' ? 'Writing…' : 'Write to TMS'}</button>
              {actMsg && <p className="small">{actMsg}</p>}
            </div>

            <div className="card">
              <h3>Shipment timeline</h3>
              <ol className="timeline">
                {d.timeline.map((t) => (
                  <li key={t.id} className={`t-${t.type}`}>
                    <span className="t-time">{dateTime(t.created_at)}</span>
                    <span className="t-label">{TIMELINE_LABEL[t.type] || t.type}</span>
                    <span className="t-detail muted">{detail(t)}</span>
                  </li>
                ))}
              </ol>
            </div>

            {d.calls?.length > 0 && (
              <div className="card">
                <h3>Voice calls</h3>
                <table className="mini">
                  <thead><tr><th>Why</th><th>Status</th><th>Turns</th><th>Length</th></tr></thead>
                  <tbody>{d.calls.map((v) => <tr key={v.id} title={v.error || v.to_masked || ''}><td>{v.trigger === 'no_reply' ? 'No reply' : 'Ops'}</td><td>{v.status}</td><td>{v.turns}</td><td>{v.duration_s ? `${v.duration_s}s` : '—'}</td></tr>)}</tbody>
                </table>
              </div>
            )}

            {d.writes.length > 0 && (
              <div className="card">
                <h3>TMS writes</h3>
                <table className="mini">
                  <thead><tr><th>Action</th><th>Status</th><th>Tries</th></tr></thead>
                  <tbody>{d.writes.map((w) => <tr key={w.idempotency_key} title={w.idempotency_key}><td>{w.action}</td><td>{w.status}</td><td>{w.attempts}</td></tr>)}</tbody>
                </table>
              </div>
            )}
          </aside>
        </div>
      </main>
    </div>
  );
}

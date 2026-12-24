import { useEffect, useState, useCallback } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import { REASONS, LANGS, STATES, ago, pct, outcomeLabel } from '../format.js';
import OpsHeader from './OpsHeader.jsx';

function Metric({ label, value, sub, tone }) {
  return (
    <div className={`metric ${tone || ''}`}>
      <div className="metric-label">{label}</div>
      <div className="metric-value">{value}</div>
      {sub && <div className="metric-sub">{sub}</div>}
    </div>
  );
}

function minutes(m) {
  if (m == null) return '–';
  if (m < 1) return `${Math.round(m * 60)}s`;
  if (m < 120) return `${Math.round(m)} min`;
  return `${(m / 60).toFixed(1)} h`;
}

export default function Console() {
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const [m, setM] = useState(null);
  const [list, setList] = useState({ total: 0, rows: [] });
  const [brands, setBrands] = useState([]);
  const [sim, setSim] = useState({ reason_code: 'CUSTOMER_NOT_REACHABLE', language: 'hi', busy: false, msg: '' });
  const filters = Object.fromEntries(params.entries());

  const load = useCallback(async () => {
    const qs = new URLSearchParams(filters).toString();
    const [metrics, rows] = await Promise.all([api('/api/ops/metrics', { ops: true }), api(`/api/ops/conversations?${qs}&limit=100`, { ops: true })]);
    setM(metrics);
    setList(rows);
  }, [params]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { load(); const t = setInterval(load, 5000); return () => clearInterval(t); }, [load]);
  useEffect(() => { api('/api/ops/brands', { ops: true }).then(setBrands).catch(() => {}); }, []);

  const setFilter = (k, v) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v); else next.delete(k);
    setParams(next, { replace: true });
  };

  async function simulate() {
    setSim((s) => ({ ...s, busy: true, msg: '' }));
    try {
      const out = await api('/api/ops/simulate', { method: 'POST', ops: true, body: { reason_code: sim.reason_code, language: sim.language, customer_name: 'Demo Customer' } });
      setSim((s) => ({ ...s, busy: false, msg: `Created ${out.awb}.`, chat: out.chat_path, id: out.conversation_id }));
      load();
    } catch (e) {
      setSim((s) => ({ ...s, busy: false, msg: e.message }));
    }
  }

  return (
    <div className="ops">
      <OpsHeader />
      <main className="ops-main">
        {m && (
          <section className="metrics">
            <Metric label="Contacted" value={m.contacted} sub={`${m.ndrs} NDRs in feed · ${pct(m.reply_rate)} replied`} />
            <Metric label="Rescued" value={m.rescued} sub={`${pct(m.rescued_pct)} of contacted`} tone="good" />
            <Metric label="Return confirmed" value={m.rto_confirmed} sub="customer didn't want it" />
            <Metric label="Needs ops" value={m.with_ops} sub={`${m.reminded} reminded · ${m.opted_out} opted out`} tone={m.with_ops ? 'warn' : ''} />
            <Metric label="Median time to resolve" value={minutes(m.median_resolve_minutes)} sub="target < 2 h" />
            <Metric label="₹ per rescue (LLM)" value={m.llm.inr_per_rescue != null ? `₹${m.llm.inr_per_rescue.toFixed(2)}` : '–'} sub={`${m.llm.calls} calls · ₹${m.llm.inr.toFixed(2)} total`} />
            <Metric label="TMS writes" value={m.tms_writes.ok} sub={`${m.tms_writes.pending} pending · ${m.tms_writes.rejected} rejected`} />
          </section>
        )}

        <section className="toolbar">
          <input placeholder="Search AWB or name" defaultValue={filters.q || ''} onKeyDown={(e) => e.key === 'Enter' && setFilter('q', e.target.value)} />
          <select value={filters.state || ''} onChange={(e) => setFilter('state', e.target.value)}>
            <option value="">All states</option>
            {Object.entries(STATES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <select value={filters.reason || ''} onChange={(e) => setFilter('reason', e.target.value)}>
            <option value="">All reasons</option>
            {Object.entries(REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <select value={filters.language || ''} onChange={(e) => setFilter('language', e.target.value)}>
            <option value="">All languages</option>
            {Object.entries(LANGS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <select value={filters.brand || ''} onChange={(e) => setFilter('brand', e.target.value)}>
            <option value="">All brands</option>
            {brands.map((b) => <option key={b.brand} value={b.brand}>{b.brand}</option>)}
          </select>
          <select value={filters.channel || ''} onChange={(e) => setFilter('channel', e.target.value)}>
            <option value="">All channels</option>
            <option value="web">Auto-contact</option>
            <option value="demo">Demo</option>
            <option value="eval">Test hook</option>
          </select>
          <label className="check"><input type="checkbox" checked={filters.attention === '1'} onChange={(e) => setFilter('attention', e.target.checked ? '1' : '')} /> Needs attention</label>
          <span className="count">{list.total} conversations · live</span>
        </section>

        <div className="ops-grid">
          <section className="table-wrap">
            <table className="convs">
              <thead>
                <tr><th>Customer</th><th>Reason</th><th>State</th><th>Last message</th><th>Lang</th><th>Updated</th></tr>
              </thead>
              <tbody>
                {list.rows.map((r) => (
                  <tr key={r.id} onClick={() => nav(`/ops/c/${r.id}`)}>
                    <td>
                      <div className="strong">{r.customer_name}</div>
                      <div className="muted mono">{r.awb} · {r.brand} · {r.city}</div>
                    </td>
                    <td>{REASONS[r.reason_code]}</td>
                    <td>
                      <span className={`pill s-${r.state}`}>{STATES[r.state]}</span>
                      {r.handled_by === 'human' && <span className="pill human">Human</span>}
                      {r.outcome && <div className="muted small">{outcomeLabel(r.outcome)}</div>}
                    </td>
                    <td className="preview">
                      {r.last_message && <><span className={`who ${r.last_message.role}`}>{r.last_message.role === 'customer' ? 'Customer' : r.last_message.role === 'ops' ? 'Ops' : 'Bot'}:</span> {r.last_message.text}</>}
                    </td>
                    <td>{LANGS[r.language] || r.language}</td>
                    <td className="muted">{ago(r.updated_at)}</td>
                  </tr>
                ))}
                {!list.rows.length && <tr><td colSpan="6" className="empty">No conversations match these filters.</td></tr>}
              </tbody>
            </table>
          </section>

          <aside className="side">
            <div className="card">
              <h3>Simulate a failed delivery</h3>
              <p className="muted small">Creates a fresh NDR in the TMS sandbox and starts the customer chat.</p>
              <select value={sim.reason_code} onChange={(e) => setSim({ ...sim, reason_code: e.target.value })}>
                {Object.entries(REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              <select value={sim.language} onChange={(e) => setSim({ ...sim, language: e.target.value })}>
                <option value="en">English</option><option value="hi">Hindi</option><option value="ta">Tamil</option>
              </select>
              <button className="btn primary" disabled={sim.busy} onClick={simulate}>{sim.busy ? 'Creating…' : 'Create NDR'}</button>
              {sim.msg && <p className="small">{sim.msg} {sim.chat && <><a href={sim.chat} target="_blank" rel="noreferrer">Open customer chat ↗</a> · <Link to={`/ops/c/${sim.id}`}>Open in console</Link></>}</p>}
            </div>
            {m && (
              <div className="card">
                <h3>By failure reason</h3>
                <table className="mini">
                  <thead><tr><th>Reason</th><th>Contacted</th><th>Rescued</th><th>RTO</th></tr></thead>
                  <tbody>
                    {m.by_reason.map((r) => (
                      <tr key={r.reason_code}><td>{REASONS[r.reason_code]}</td><td>{r.contacted}</td><td>{r.rescued}</td><td>{r.rto}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </aside>
        </div>
      </main>
    </div>
  );
}

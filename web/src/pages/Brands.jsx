import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { LANGS } from '../format.js';
import OpsHeader from './OpsHeader.jsx';

const ACTIONS = { reattempt: 'Re-attempt', address_update: 'Address change', prepaid: 'Switch to prepaid', rto: 'Confirm return' };
const TONES = { friendly: 'Friendly', formal: 'Formal', concise: 'Concise' };

function BrandRow({ b, onSaved }) {
  const [v, setV] = useState(b);
  const [state, setState] = useState('');
  const dirty = JSON.stringify(v) !== JSON.stringify(b);
  const toggle = (k, x) => setV({ ...v, [k]: v[k].includes(x) ? v[k].filter((y) => y !== x) : [...v[k], x] });
  async function save() {
    setState('saving');
    await api(`/api/ops/brands/${encodeURIComponent(v.brand)}`, { method: 'PUT', ops: true, body: v });
    setState('saved');
    onSaved();
  }
  return (
    <tr>
      <td className="strong">{v.brand}</td>
      <td>
        <select value={v.tone} onChange={(e) => setV({ ...v, tone: e.target.value })}>
          {Object.entries(TONES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      </td>
      <td>{Object.entries(ACTIONS).map(([k, l]) => (
        <label key={k} className="check"><input type="checkbox" checked={v.allowed_actions.includes(k)} onChange={() => toggle('allowed_actions', k)} />{l}</label>
      ))}</td>
      <td>{Object.entries(LANGS).map(([k, l]) => (
        <label key={k} className="check"><input type="checkbox" checked={v.languages.includes(k)} disabled={k === 'en'} onChange={() => toggle('languages', k)} />{l}</label>
      ))}</td>
      <td><button className="btn small primary" disabled={!dirty || state === 'saving'} onClick={save}>{state === 'saving' ? 'Saving…' : 'Save'}</button>{state === 'saved' && !dirty && <span className="muted small"> saved</span>}</td>
    </tr>
  );
}

export default function Brands() {
  const [rows, setRows] = useState([]);
  const load = () => api('/api/ops/brands', { ops: true }).then(setRows);
  useEffect(() => { load(); }, []);
  return (
    <div className="ops">
      <OpsHeader />
      <main className="ops-main">
        <h1 className="page-title">Brand settings</h1>
        <p className="muted">What the agent may do and say for each brand. An action that's switched off goes to the ops desk instead. If a customer writes in a language the brand doesn't support, the agent replies in English.</p>
        <div className="card table-wrap">
          <table className="brands">
            <thead><tr><th>Brand</th><th>Tone</th><th>Allowed actions</th><th>Languages</th><th /></tr></thead>
            <tbody>{rows.map((b) => <BrandRow key={b.brand} b={b} onSaved={load} />)}</tbody>
          </table>
        </div>
      </main>
    </div>
  );
}

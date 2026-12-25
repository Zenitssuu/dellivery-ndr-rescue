import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { REASONS } from '../format.js';

export default function Landing() {
  const nav = useNavigate();
  const [reason, setReason] = useState('CUSTOMER_NOT_REACHABLE');
  const [language, setLanguage] = useState('en');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  async function tryIt(mode = 'chat') {
    setBusy(true);
    setErr('');
    try {
      const out = await api('/api/demo/start', { method: 'POST', body: { reason_code: reason, language } });
      nav(mode === 'call' ? out.chat_path.replace(/^\/c\//, '/call/') : out.chat_path);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="landing">
      <header className="landing-head">
        <span className="logo">Dellivery <b>NDR Rescue</b></span>
        <Link className="btn ghost" to="/ops">Ops console →</Link>
      </header>
      <main className="landing-main">
        <section className="hero">
          <h1>Save failed cash-on-delivery orders before they turn into returns.</h1>
          <p>
            When a delivery fails, an AI agent messages the customer within minutes, in English, Hindi, Hinglish or Tamil.
            It books a new slot, fixes the address, switches them to online payment, or confirms the return, then writes
            the result back to the TMS exactly once. The NDR desk watches every chat and can take over at any time.
          </p>
          <ul className="facts">
            <li><b>4</b> languages, replies in the customer's script</li>
            <li><b>0</b> double-booked re-attempts, even when the TMS drops responses</li>
            <li><b>₹0.05</b> LLM cost per rescued shipment</li>
          </ul>
        </section>

        <section className="card try">
          <h2>Try it as a customer</h2>
          <p className="muted">This creates a real failed delivery in the TMS sandbox and opens the chat the customer would get.</p>
          <label>Why the delivery failed
            <select value={reason} onChange={(e) => setReason(e.target.value)}>
              {Object.entries(REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label>Customer's preferred language
            <select value={language} onChange={(e) => setLanguage(e.target.value)}>
              <option value="en">English</option>
              <option value="hinglish">Hinglish</option>
              <option value="hi">Hindi</option>
              <option value="ta">Tamil</option>
            </select>
          </label>
          <div className="try-buttons">
            <button className="btn primary" disabled={busy} onClick={() => tryIt('chat')}>{busy ? 'Creating…' : 'Start a demo chat'}</button>
            <button className="btn" disabled={busy} onClick={() => tryIt('call')} title="The call a customer gets when they don't reply to the chat">📞 Get a demo call</button>
          </div>
          {err && <p className="error">{err}</p>}
          <p className="hint">Try: "kal shaam ko aana", "the pincode is 41102" then "sorry 411021", "give me a discount", or "STOP". The call runs in your browser (Chrome works best: allow the microphone).</p>
        </section>
      </main>
      <footer className="landing-foot">
        India AI Open · Round 2 · Forward Deployed Engineer ·{' '}
        <a href="https://github.com/Zenitssuu/dellivery-ndr-rescue" target="_blank" rel="noreferrer">Source on GitHub</a>
      </footer>
    </div>
  );
}

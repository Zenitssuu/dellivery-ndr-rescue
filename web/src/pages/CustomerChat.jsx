// What the customer sees: a WhatsApp-style chat for one shipment.
import { useEffect, useRef, useState, useCallback } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api.js';
import { time } from '../format.js';
import { mergeMessages } from '../messages.js';

export default function CustomerChat() {
  const { token } = useParams();
  const [info, setInfo] = useState(null);
  const [msgs, setMsgs] = useState([]);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState('');
  const lastId = useRef(0);
  const bottom = useRef(null);

  const poll = useCallback(async () => {
    try {
      const d = await api(`/api/chat/${token}?after=${lastId.current}`);
      setInfo(d);
      if (d.messages.length) {
        lastId.current = Math.max(lastId.current, d.messages[d.messages.length - 1].id);
        setMsgs((m) => mergeMessages(m, d.messages));
      }
    } catch (e) {
      if (e.status === 404) setErr('This chat link is not valid.');
    }
  }, [token]);

  useEffect(() => { poll(); const t = setInterval(poll, 2500); return () => clearInterval(t); }, [poll]);
  useEffect(() => { bottom.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }); }, [msgs, sending]);

  async function send(e) {
    e?.preventDefault();
    const t = text.trim();
    if (!t || sending) return;
    setText('');
    setSending(true);
    setMsgs((m) => [...m, { id: `local-${Date.now()}`, local: true, from: 'customer', text: t, at: new Date().toISOString() }]);
    try {
      await api(`/api/chat/${token}/messages`, { method: 'POST', body: { text: t } });
      await poll();
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setSending(false);
    }
  }

  if (err && !info) return <div className="wa"><div className="wa-empty">{err}</div></div>;

  return (
    <div className="wa">
      <header className="wa-head">
        <div className="wa-avatar">{info?.brand?.[0] || '·'}</div>
        <div>
          <div className="wa-name">{info?.brand || '…'} Delivery</div>
          <div className="wa-sub">{info?.with_human ? 'Support team' : 'Automated assistant'} · via Dellivery</div>
        </div>
        <Link className="wa-call" to={`/call/${token}`} title="Demo: the call a customer gets if they don't reply">📞</Link>
      </header>
      <main className="wa-body">
        <div className="wa-note">Messages about your order{info?.item ? ` (${info.item})` : ''}. Reply STOP to opt out, HELP for a person.</div>
        {msgs.map((m) => (
          <div key={m.id} className={`wa-msg ${m.from === 'customer' ? 'out' : 'in'}`}>
            {m.from === 'support' && <div className="wa-from">Support team</div>}
            {m.via && m.via !== 'chat' && <div className="wa-from">📞 On the call</div>}
            <div className="wa-text">{m.text}</div>
            <div className="wa-time">{time(m.at)}{m.from === 'customer' && <span className="wa-ticks">{m.local ? ' ✓' : ' ✓✓'}</span>}</div>
          </div>
        ))}
        {sending && !info?.with_human && <div className="wa-msg in typing"><span /><span /><span /></div>}
        <div ref={bottom} />
      </main>
      <form className="wa-input" onSubmit={send}>
        <input placeholder={info?.state === 'opted_out' ? 'You have opted out' : 'Type a message'} value={text} onChange={(e) => setText(e.target.value)} disabled={info?.state === 'opted_out'} />
        <button type="submit" disabled={!text.trim() || sending} aria-label="Send">➤</button>
      </form>
    </div>
  );
}

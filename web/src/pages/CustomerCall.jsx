// Browser phone demo: the outbound call a non-responder gets, without a phone line.
// The browser speaks the agent's lines (speechSynthesis) and listens to the customer (SpeechRecognition);
// what it hears goes to the same agent as the chat and the Twilio call. Where speech recognition
// isn't available (Firefox, Safari without permission) you can type what you'd say.
import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api.js';

const Recognition = typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition);
const DONE = ['resolved', 'rto', 'opted_out', 'closed'];

function pickVoice(bcp47) {
  const voices = window.speechSynthesis?.getVoices() || [];
  const base = bcp47.split('-')[0];
  return voices.find((v) => v.lang === bcp47) || voices.find((v) => v.lang?.replace('_', '-') === bcp47) || voices.find((v) => v.lang?.startsWith(base)) || null;
}

function speak(text, bcp47) {
  return new Promise((resolve) => {
    if (!window.speechSynthesis || !text) return resolve();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = bcp47;
    const v = pickVoice(bcp47);
    if (v) u.voice = v;
    u.rate = 1;
    u.onend = resolve;
    u.onerror = resolve;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  });
}

function listenOnce(bcp47) {
  return new Promise((resolve) => {
    const r = new Recognition();
    r.lang = bcp47;
    r.interimResults = false;
    r.maxAlternatives = 1;
    let heard = '';
    r.onresult = (e) => { heard = e.results[0][0].transcript; };
    r.onerror = () => {};
    r.onend = () => resolve(heard.trim());
    r.start();
  });
}

const fmt = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

export default function CustomerCall() {
  const { token } = useParams();
  const [info, setInfo] = useState(null);
  const [phase, setPhase] = useState('ringing'); // ringing | speaking | listening | thinking | typing | ended
  const [lines, setLines] = useState([]);
  const [secs, setSecs] = useState(0);
  const [typed, setTyped] = useState('');
  const [err, setErr] = useState('');
  const live = useRef(false);
  const call = useRef(null);
  const typedResolve = useRef(null);

  useEffect(() => {
    api(`/api/chat/${token}`).then(setInfo).catch((e) => setErr(e.status === 404 ? 'This call link is not valid.' : e.message));
    window.speechSynthesis?.getVoices(); // warm up the voice list
    return () => { live.current = false; window.speechSynthesis?.cancel(); };
  }, [token]);

  useEffect(() => {
    if (phase === 'ringing' || phase === 'ended') return undefined;
    const t = setInterval(() => setSecs((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [phase]);

  const add = (who, text) => setLines((l) => [...l, { who, text, id: l.length }]);

  async function agentSays(text, bcp47) {
    add('agent', text);
    setPhase('speaking');
    await speak(text, bcp47);
  }

  async function hear(bcp47) {
    if (Recognition) {
      setPhase('listening');
      return listenOnce(bcp47);
    }
    setPhase('typing');
    return new Promise((resolve) => { typedResolve.current = resolve; });
  }

  async function answer() {
    live.current = true;
    try {
      const start = await api(`/api/chat/${token}/call`, { method: 'POST' });
      call.current = start;
      let bcp47 = start.speech;
      await agentSays(start.text, bcp47);
      if (start.end) return hangUp(false);
      let misses = 0;
      for (let turn = 0; turn < 8 && live.current; turn++) {
        const heard = await hear(bcp47);
        if (!live.current) return;
        if (!heard) {
          if (++misses >= 2) { await agentSays(start.lines.no_input, bcp47); return hangUp(false); }
          await agentSays(start.lines.retry, bcp47);
          turn--;
          continue;
        }
        misses = 0;
        add('customer', heard);
        setPhase('thinking');
        const out = await api(`/api/chat/${token}/messages`, { method: 'POST', body: { text: heard, via: 'browser_voice' } });
        bcp47 = out.speech || bcp47;
        if (out.spoken) await agentSays(out.spoken, bcp47);
        if (DONE.includes(out.state)) { await agentSays(start.lines.goodbye, bcp47); return hangUp(false); }
        if (!['opened', 'collecting', 'confirming'].includes(out.state)) { await agentSays(start.lines.with_team, bcp47); return hangUp(false); }
      }
      hangUp(false);
    } catch (e) {
      setErr(e.message);
      hangUp(false);
    }
  }

  function hangUp(byUser = true) {
    live.current = false;
    window.speechSynthesis?.cancel();
    typedResolve.current?.('');
    if (byUser) add('system', 'You hung up.');
    setPhase('ended');
  }

  function sendTyped(e) {
    e.preventDefault();
    const t = typed.trim();
    if (!t || !typedResolve.current) return;
    setTyped('');
    const r = typedResolve.current;
    typedResolve.current = null;
    r(t);
  }

  if (err && !info) return <div className="phone"><div className="phone-empty">{err}</div></div>;
  const status = { ringing: 'Incoming call…', speaking: 'Agent speaking', listening: 'Listening… speak now', thinking: 'One moment…', typing: 'Type what you would say', ended: 'Call ended' }[phase];

  return (
    <div className="phone">
      <div className="phone-top">
        <div className="phone-avatar">{info?.brand?.[0] || '·'}</div>
        <div className="phone-name">{info?.brand || '…'} Delivery</div>
        <div className="phone-status">{status}{phase !== 'ringing' && phase !== 'ended' ? ` · ${fmt(secs)}` : ''}</div>
        {phase === 'listening' && <div className="phone-mic"><span /><span /><span /></div>}
      </div>
      <div className="phone-transcript">
        {lines.length === 0 && <p className="muted">The same agent as the chat, on a call. Answer, then talk: try "tomorrow evening", "kal shaam ko", or "stop".{!Recognition && ' Your browser has no speech recognition, so you can type instead.'}</p>}
        {lines.map((l) => <div key={l.id} className={`pt ${l.who}`}>{l.who === 'agent' ? '🔊 ' : l.who === 'customer' ? '🎙 ' : ''}{l.text}</div>)}
      </div>
      {phase === 'typing' && (
        <form className="phone-type" onSubmit={sendTyped}>
          <input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="What you'd say on the call" />
          <button className="btn primary" type="submit">Say</button>
        </form>
      )}
      <div className="phone-actions">
        {phase === 'ringing' && <button className="call-btn answer" onClick={answer} aria-label="Answer">📞</button>}
        {phase !== 'ringing' && phase !== 'ended' && <button className="call-btn hang" onClick={() => hangUp(true)} aria-label="Hang up">✆</button>}
        {phase === 'ended' && <Link className="btn" to={`/c/${token}`}>Open the chat →</Link>}
      </div>
      {err && <p className="error" style={{ textAlign: 'center' }}>{err}</p>}
    </div>
  );
}

import { useState } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { api, auth } from '../api.js';

export default function Login() {
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      const out = await api('/api/ops/login', { method: 'POST', body: { email, password } });
      auth.set(out.token);
      nav(params.get('next') || '/ops', { replace: true });
    } catch {
      setErr('Wrong email or password.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-wrap">
      <form className="card login" onSubmit={submit}>
        <Link to="/" className="logo">Dellivery <b>NDR Rescue</b></Link>
        <h1>NDR desk sign-in</h1>
        <label>Email<input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
        <label>Password<input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
        <button className="btn primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        {err && <p className="error">{err}</p>}
        <p className="hint">Test login is in the project README.</p>
      </form>
    </div>
  );
}

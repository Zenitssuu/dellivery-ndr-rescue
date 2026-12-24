import { NavLink, useNavigate } from 'react-router-dom';
import { auth } from '../api.js';

export default function OpsHeader() {
  const nav = useNavigate();
  return (
    <header className="ops-head">
      <NavLink to="/ops" className="logo">Dellivery <b>NDR Rescue</b></NavLink>
      <nav>
        <NavLink to="/ops" end>Conversations</NavLink>
        <NavLink to="/ops/brands">Brand settings</NavLink>
      </nav>
      <button className="btn ghost small" onClick={() => { auth.clear(); nav('/login'); }}>Sign out</button>
    </header>
  );
}

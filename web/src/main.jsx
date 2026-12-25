import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import './styles.css';
import Landing from './pages/Landing.jsx';
import Login from './pages/Login.jsx';
import Console from './pages/Console.jsx';
import Conversation from './pages/Conversation.jsx';
import Brands from './pages/Brands.jsx';
import CustomerChat from './pages/CustomerChat.jsx';
import CustomerCall from './pages/CustomerCall.jsx';
import { auth } from './api.js';

function RequireOps({ children }) {
  return auth.get() ? children : <Navigate to={`/login?next=${encodeURIComponent(location.pathname)}`} replace />;
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/login" element={<Login />} />
        <Route path="/ops" element={<RequireOps><Console /></RequireOps>} />
        <Route path="/ops/c/:id" element={<RequireOps><Conversation /></RequireOps>} />
        <Route path="/ops/brands" element={<RequireOps><Brands /></RequireOps>} />
        <Route path="/c/:token" element={<CustomerChat />} />
        <Route path="/call/:token" element={<CustomerCall />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);

import { useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { session } from './api';
import { Login } from './pages/Login';
import { Dashboard } from './pages/Dashboard';
import { Campaigns } from './pages/Campaigns';
import { NewCampaign } from './pages/NewCampaign';
import { CampaignDetail } from './pages/CampaignDetail';
import { Messages } from './pages/Messages';
import { Templates } from './pages/Templates';
import { OptOuts } from './pages/OptOuts';
import { Billing } from './pages/Billing';
import { Settings } from './pages/Settings';
import { Admin } from './pages/Admin';

const NAV = [
  ['/', 'Inicio'],
  ['/campanas', 'Campañas'],
  ['/mensajes', 'Mensajes'],
  ['/plantillas', 'Plantillas'],
  ['/exclusion', 'Lista de exclusión'],
  ['/saldo', 'Saldo'],
  ['/configuracion', 'Configuración'],
] as const;

export function App() {
  const [key, setKey] = useState(session.apiKey);
  const navigate = useNavigate();
  const location = useLocation();

  if (location.pathname.startsWith('/administracion')) {
    return (
      <Routes>
        <Route path="/administracion/*" element={<Admin />} />
      </Routes>
    );
  }

  if (!key) return <Login onLogin={(k) => setKey(k)} />;

  const logout = () => {
    session.apiKey = null;
    setKey(null);
    navigate('/');
  };

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">
          SIMLAT<span>Mensajería</span>
        </div>
        <nav>
          {NAV.map(([to, label]) => (
            <NavLink key={to} to={to} end={to === '/'}>
              {label}
            </NavLink>
          ))}
        </nav>
        <button className="link logout" onClick={logout}>
          Salir
        </button>
      </aside>
      <main className="content">
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/campanas" element={<Campaigns />} />
          <Route path="/campanas/nueva" element={<NewCampaign />} />
          <Route path="/campanas/:id" element={<CampaignDetail />} />
          <Route path="/mensajes" element={<Messages />} />
          <Route path="/plantillas" element={<Templates />} />
          <Route path="/exclusion" element={<OptOuts />} />
          <Route path="/saldo" element={<Billing />} />
          <Route path="/configuracion" element={<Settings />} />
          <Route path="*" element={<Navigate to="/" />} />
        </Routes>
      </main>
    </div>
  );
}

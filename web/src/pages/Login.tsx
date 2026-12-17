import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, session, type Account } from '../api';
import { Alert, errorText } from '../ui';

export function Login({ onLogin }: { onLogin: (key: string) => void }) {
  const [key, setKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    session.apiKey = key.trim();
    try {
      await api.get<Account>('/v1/account');
      onLogin(key.trim());
    } catch (err) {
      session.apiKey = null;
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login">
      <form className="card login-card" onSubmit={submit}>
        <div className="brand big">
          SIMLAT<span>Portal de mensajería</span>
        </div>
        <label>
          Llave de API
          <input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="sk_live_..." autoFocus required />
        </label>
        <Alert>{error}</Alert>
        <button className="primary" disabled={busy}>
          {busy ? 'Ingresando…' : 'Ingresar'}
        </button>
        <p className="muted small">La llave se guarda solo mientras esta pestaña esté abierta.</p>
        <Link className="small" to="/administracion">
          Administración SIMLAT
        </Link>
      </form>
    </div>
  );
}

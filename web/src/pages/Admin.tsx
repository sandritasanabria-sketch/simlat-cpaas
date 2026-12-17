import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, session, type Account, type Template } from '../api';
import { CATEGORY_LABEL, fmtDate, fmtMoney } from '../format';
import { Alert, Badge, Card, Empty, errorText, useLoad } from '../ui';

type PendingTemplate = Template & { accountId: string; accountName: string };

/** Panel interno de SIMLAT: cuentas, recargas, remitentes y aprobación de plantillas. */
export function Admin() {
  const [token, setToken] = useState(session.adminToken);
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (!token) {
    const submit = async (e: FormEvent) => {
      e.preventDefault();
      session.adminToken = input.trim();
      try {
        await api.admin.get('/admin/accounts');
        setToken(input.trim());
      } catch (err) {
        session.adminToken = null;
        setError(errorText(err));
      }
    };
    return (
      <div className="login">
        <form className="card login-card" onSubmit={submit}>
          <div className="brand big">SIMLAT<span>Administración</span></div>
          <label>
            Token de administración
            <input type="password" value={input} onChange={(e) => setInput(e.target.value)} required autoFocus />
          </label>
          <Alert>{error}</Alert>
          <button className="primary">Ingresar</button>
          <Link className="small" to="/">Volver al portal de clientes</Link>
        </form>
      </div>
    );
  }

  return (
    <div className="content admin">
      <div className="admin-head">
        <h1>Administración SIMLAT</h1>
        <button className="link" onClick={() => { session.adminToken = null; setToken(null); }}>Salir</button>
      </div>
      <PendingTemplates />
      <Accounts />
    </div>
  );
}

function PendingTemplates() {
  const { data, error, reload } = useLoad(() => api.admin.get<{ items: PendingTemplate[] }>('/admin/templates/pending'));
  const approve = async (id: string) => {
    await api.admin.post(`/admin/templates/${id}/approve`);
    void reload();
  };
  const reject = async (id: string) => {
    const reason = prompt('Motivo del rechazo (lo verá el cliente):');
    if (!reason || reason.length < 3) return;
    await api.admin.post(`/admin/templates/${id}/reject`, { reason });
    void reload();
  };
  return (
    <Card title="Plantillas por aprobar">
      <Alert>{error}</Alert>
      {!data ? (
        <p className="muted">Cargando…</p>
      ) : data.items.length === 0 ? (
        <Empty>No hay plantillas pendientes.</Empty>
      ) : (
        <table>
          <thead><tr><th>Cliente</th><th>Nombre</th><th>Tipo</th><th>Texto</th><th>Enviada</th><th /></tr></thead>
          <tbody>
            {data.items.map((t) => (
              <tr key={t.id}>
                <td>{t.accountName}</td>
                <td>{t.name}</td>
                <td>{CATEGORY_LABEL[t.category]}</td>
                <td className="msg-text wide">{t.body}</td>
                <td className="nowrap">{fmtDate(t.createdAt)}</td>
                <td className="nowrap">
                  <button className="primary" onClick={() => void approve(t.id)}>Aprobar</button>{' '}
                  <button onClick={() => void reject(t.id)}>Rechazar</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

function Accounts() {
  const { data, error, reload } = useLoad(() => api.admin.get<{ items: Account[] }>('/admin/accounts'));
  const [name, setName] = useState('');
  const [nit, setNit] = useState('');
  const [price, setPrice] = useState('30');
  const [newKey, setNewKey] = useState<{ name: string; key: string } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const r = await api.admin.post<{ account: Account; apiKey: string }>('/admin/accounts', {
        name,
        nit: nit || undefined,
        smsPriceCop: Number(price),
      });
      setNewKey({ name: r.account.name, key: r.apiKey });
      setName('');
      setNit('');
      void reload();
    } catch (err) {
      setMsg(errorText(err));
    }
  };

  const topup = async (a: Account) => {
    const v = prompt(`Valor a recargar a ${a.name} (pesos):`);
    const amount = Number(v?.replace(/[^\d]/g, ''));
    if (!amount) return;
    try {
      await api.admin.post(`/admin/accounts/${a.id}/topup`, { amountCop: amount, note: 'Recarga desde el panel' });
      void reload();
    } catch (err) {
      setMsg(errorText(err));
    }
  };

  const addSender = async (a: Account) => {
    const value = prompt('Código corto (4 a 6 dígitos) o Sender ID alfanumérico (3 a 11 caracteres):');
    if (!value) return;
    try {
      await api.admin.post(`/admin/accounts/${a.id}/senders`, { value, type: /^\d+$/.test(value) ? 'short_code' : 'alphanumeric' });
      setMsg(null);
      alert(`Remitente ${value} asignado a ${a.name}`);
    } catch (err) {
      setMsg(errorText(err));
    }
  };

  const toggle = async (a: Account) => {
    await api.admin.post(`/admin/accounts/${a.id}/status`, { status: a.status === 'active' ? 'suspended' : 'active' });
    void reload();
  };

  return (
    <Card title="Cuentas de clientes">
      <Alert>{error ?? msg}</Alert>
      <form className="filters" onSubmit={create}>
        <input placeholder="Razón social" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} />
        <input placeholder="NIT" value={nit} onChange={(e) => setNit(e.target.value)} />
        <input placeholder="Precio por SMS" type="number" min="1" step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} />
        <button className="primary">Crear cuenta</button>
      </form>
      {newKey && (
        <Alert kind="ok">
          Llave de API de {newKey.name} (cópiala ahora, no se vuelve a mostrar): <code>{newKey.key}</code>
        </Alert>
      )}
      {!data ? (
        <p className="muted">Cargando…</p>
      ) : (
        <table>
          <thead><tr><th>Cliente</th><th>NIT</th><th>Estado</th><th>Saldo</th><th>Precio SMS</th><th>Creada</th><th /></tr></thead>
          <tbody>
            {data.items.map((a) => (
              <tr key={a.id}>
                <td>{a.name}</td>
                <td>{a.nit ?? '—'}</td>
                <td><Badge status={a.status} /></td>
                <td className="nowrap">{fmtMoney(a.balanceCop)}</td>
                <td>{fmtMoney(a.smsPriceCop)}</td>
                <td className="nowrap">{fmtDate(a.createdAt)}</td>
                <td className="nowrap">
                  <button onClick={() => void topup(a)}>Recargar</button>{' '}
                  <button onClick={() => void addSender(a)}>Remitente</button>{' '}
                  <button className="link" onClick={() => void toggle(a)}>{a.status === 'active' ? 'Suspender' : 'Activar'}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

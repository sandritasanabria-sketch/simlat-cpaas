import { useState } from 'react';
import { api, type Message } from '../api';
import { CATEGORY_LABEL, STATUS_LABEL, fmtDate, fmtMoney, fmtPhone, lastDays } from '../format';
import { Alert, Badge, Card, Empty, errorText, useLoad } from '../ui';

export function Messages() {
  const [status, setStatus] = useState('');
  const [to, setTo] = useState('');
  const [query, setQuery] = useState({ status: '', to: '' });
  const [days, setDays] = useState(30);
  const [dlError, setDlError] = useState<string | null>(null);

  const { data, error } = useLoad(() => {
    const p = new URLSearchParams({ limit: '200' });
    if (query.status) p.set('status', query.status);
    if (query.to) p.set('to', query.to);
    return api.get<{ items: Message[] }>(`/v1/sms?${p}`);
  }, [query]);

  const exportCsv = async () => {
    const r = lastDays(days);
    try {
      setDlError(null);
      await api.download(`/v1/reports/messages.csv?from=${r.from}&to=${r.to}`, `mensajes-${days}-dias.csv`);
    } catch (e) {
      setDlError(errorText(e));
    }
  };

  return (
    <>
      <h1>Mensajes</h1>
      <Alert>{error ?? dlError}</Alert>
      <Card
        actions={
          <>
            <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
              <option value={7}>Últimos 7 días</option>
              <option value={30}>Últimos 30 días</option>
              <option value={90}>Últimos 90 días</option>
            </select>
            <button onClick={exportCsv}>Descargar CSV</button>
          </>
        }
      >
        <form
          className="filters"
          onSubmit={(e) => {
            e.preventDefault();
            setQuery({ status, to });
          }}
        >
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Todos los estados</option>
            {['scheduled', 'queued', 'sent', 'delivered', 'failed', 'cancelled'].map((s) => (
              <option key={s} value={s}>{STATUS_LABEL[s]}</option>
            ))}
          </select>
          <input placeholder="Celular" value={to} onChange={(e) => setTo(e.target.value)} />
          <button>Buscar</button>
        </form>
        {!data ? (
          <p className="muted">Cargando…</p>
        ) : data.items.length === 0 ? (
          <Empty>No hay mensajes con esos filtros.</Empty>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr><th>Fecha</th><th>Celular</th><th>Tipo</th><th>Mensaje</th><th>SMS</th><th>Costo</th><th>Estado</th></tr>
              </thead>
              <tbody>
                {data.items.map((m) => (
                  <tr key={m.id}>
                    <td className="nowrap">{fmtDate(m.createdAt)}</td>
                    <td className="nowrap">{fmtPhone(m.to)}</td>
                    <td>{CATEGORY_LABEL[m.category]}</td>
                    <td className="msg-text" title={m.body}>{m.body}</td>
                    <td>{m.segments}</td>
                    <td className="nowrap">{fmtMoney(m.priceCop)}</td>
                    <td>
                      <Badge status={m.status} />
                      {m.status === 'scheduled' && <div className="small muted">{fmtDate(m.sendAt)}</div>}
                      {m.errorCode && <div className="small muted">{m.errorCode}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

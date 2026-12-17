import { useEffect, useState, type FormEvent } from 'react';
import { api, type Category, type Template } from '../api';
import { CATEGORY_LABEL, fmtDate } from '../format';
import { Alert, Badge, Card, Empty, errorText, useLoad } from '../ui';

interface PreviewInfo {
  encoding: string;
  units: number;
  segments: number;
  priceCop: number;
}

export function Templates() {
  const { data, error, reload } = useLoad(() => api.get<{ items: Template[] }>('/v1/templates'));
  const [name, setName] = useState('');
  const [category, setCategory] = useState<Category>('transactional');
  const [body, setBody] = useState('');
  const [info, setInfo] = useState<PreviewInfo | null>(null);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (!body) return setInfo(null);
    const t = setTimeout(() => {
      api.post<PreviewInfo>('/v1/sms/preview', { text: body }).then(setInfo).catch(() => setInfo(null));
    }, 300);
    return () => clearTimeout(t);
  }, [body]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/v1/templates', { name, category, body });
      setMsg({ kind: 'ok', text: 'Plantilla enviada a revisión. SIMLAT la aprobará antes de que puedas usarla.' });
      setName('');
      setBody('');
      void reload();
    } catch (err) {
      setMsg({ kind: 'error', text: errorText(err) });
    }
  };

  return (
    <>
      <h1>Plantillas</h1>
      <Alert>{error}</Alert>
      <Card title="Nueva plantilla">
        <form onSubmit={submit}>
          <div className="grid2">
            <label>
              Nombre
              <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} placeholder="recordatorio-pago" />
            </label>
            <label>
              Tipo
              <select value={category} onChange={(e) => setCategory(e.target.value as Category)}>
                {Object.entries(CATEGORY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
          </div>
          <label>
            Texto (usa {'{{variable}}'} para datos que cambian, por ejemplo {'{{nombre}}'})
            <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={4} required maxLength={1530} />
          </label>
          {info && (
            <p className="small muted">
              {info.units} caracteres · {info.segments} SMS ({info.encoding === 'UCS2' ? 'con tildes o símbolos especiales: 70 caracteres por SMS' : '160 caracteres por SMS'})
            </p>
          )}
          <p className="small muted">
            Transaccional: códigos, alertas y confirmaciones (salen a cualquier hora). Marketing y cobranza: solo en horario permitido; incluye cómo darse de baja, por ejemplo "Responde SALIR".
          </p>
          {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
          <button className="primary">Enviar a revisión</button>
        </form>
      </Card>
      <Card title="Mis plantillas">
        {!data ? (
          <p className="muted">Cargando…</p>
        ) : data.items.length === 0 ? (
          <Empty>Aún no tienes plantillas.</Empty>
        ) : (
          <table>
            <thead><tr><th>Nombre</th><th>Tipo</th><th>Texto</th><th>Estado</th><th>Creada</th></tr></thead>
            <tbody>
              {data.items.map((t) => (
                <tr key={t.id}>
                  <td>{t.name}</td>
                  <td>{CATEGORY_LABEL[t.category]}</td>
                  <td className="msg-text" title={t.body}>{t.body}</td>
                  <td>
                    <Badge status={t.status} />
                    {t.rejectionReason && <div className="small muted">{t.rejectionReason}</div>}
                  </td>
                  <td className="nowrap">{fmtDate(t.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}

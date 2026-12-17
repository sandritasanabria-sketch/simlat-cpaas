import { useState, type FormEvent } from 'react';
import { api, type Account, type Sender } from '../api';
import { Alert, Card, errorText, useLoad } from '../ui';

export function Settings() {
  const { data, error } = useLoad(async () => {
    const [account, senders] = await Promise.all([api.get<Account>('/v1/account'), api.get<{ items: Sender[] }>('/v1/senders')]);
    return { account, senders: senders.items };
  });
  const [url, setUrl] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  if (error) return <Alert>{error}</Alert>;
  if (!data) return <p className="muted">Cargando…</p>;
  const current = url ?? data.account.webhookUrl ?? '';

  const save = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const r = await api.put<{ webhookUrl: string | null; signingSecret: string }>('/v1/account/webhook', { url: current || null });
      setSecret(r.signingSecret);
      setMsg({ kind: 'ok', text: 'Webhook guardado.' });
    } catch (err) {
      setMsg({ kind: 'error', text: errorText(err) });
    }
  };

  return (
    <>
      <h1>Configuración</h1>
      <Card title="Cuenta">
        <p><strong>{data.account.name}</strong>{data.account.nit ? ` · NIT ${data.account.nit}` : ''}</p>
        <p className="small muted">ID de cuenta: {data.account.id}</p>
      </Card>
      <Card title="Remitentes aprobados">
        {data.senders.length === 0 ? (
          <p className="muted">Aún no tienes remitentes. SIMLAT los asigna al activar tu cuenta.</p>
        ) : (
          <ul>
            {data.senders.map((s) => (
              <li key={s.id}>{s.value} · {s.type === 'short_code' ? 'Código corto' : 'Sender ID'}</li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="Webhook de estados">
        <p className="muted">Te avisamos con un POST a esta dirección cada vez que un mensaje se entrega o falla. La cabecera X-Simlat-Signature trae la firma HMAC-SHA256 del cuerpo.</p>
        <form className="filters" onSubmit={save}>
          <input type="url" placeholder="https://tu-sistema.com/webhooks/sms" value={current} onChange={(e) => setUrl(e.target.value)} />
          <button className="primary">Guardar</button>
        </form>
        {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
        {secret && (
          <p>Secreto de firma: <code>{secret}</code></p>
        )}
      </Card>
    </>
  );
}

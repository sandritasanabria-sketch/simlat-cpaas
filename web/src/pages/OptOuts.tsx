import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { fmtDate, fmtPhone } from '../format';
import { Alert, Card, Empty, errorText, useLoad } from '../ui';

interface OptOut {
  phone: string;
  source: string;
  created_at: string;
}

export function OptOuts() {
  const { data, error, reload } = useLoad(() => api.get<{ items: OptOut[] }>('/v1/opt-outs'));
  const [phone, setPhone] = useState('');
  const [msg, setMsg] = useState<string | null>(null);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/v1/opt-outs', { phone });
      setPhone('');
      setMsg(null);
      void reload();
    } catch (err) {
      setMsg(errorText(err));
    }
  };

  const remove = async (p: string) => {
    if (!confirm(`¿Quitar ${fmtPhone(p)} de la lista? Volverá a recibir marketing y cobranza.`)) return;
    await api.del(`/v1/opt-outs/${p}`);
    void reload();
  };

  return (
    <>
      <h1>Lista de exclusión</h1>
      <p className="muted">Los números de esta lista no reciben marketing ni cobranza. Sí reciben mensajes transaccionales (por ejemplo, códigos de verificación). Quien responde SALIR, STOP o BAJA se agrega solo.</p>
      <Alert>{error ?? msg}</Alert>
      <Card>
        <form className="filters" onSubmit={add}>
          <input placeholder="Celular, ej. 300 123 4567" value={phone} onChange={(e) => setPhone(e.target.value)} required />
          <button className="primary">Agregar</button>
        </form>
        {!data ? (
          <p className="muted">Cargando…</p>
        ) : data.items.length === 0 ? (
          <Empty>La lista está vacía.</Empty>
        ) : (
          <table>
            <thead><tr><th>Celular</th><th>Origen</th><th>Fecha</th><th /></tr></thead>
            <tbody>
              {data.items.map((o) => (
                <tr key={o.phone}>
                  <td>{fmtPhone(o.phone)}</td>
                  <td>{o.source === 'sms' ? 'Respondió por SMS' : 'Agregado por la empresa'}</td>
                  <td>{fmtDate(o.created_at)}</td>
                  <td><button className="link" onClick={() => void remove(o.phone)}>Quitar</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}

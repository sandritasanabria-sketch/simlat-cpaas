import { useEffect } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, type Campaign } from '../api';
import { STATUS_LABEL, fmtDate, fmtInt, fmtMoney } from '../format';
import { Alert, Badge, Card, Empty, Progress, errorText, useLoad } from '../ui';

interface Detail extends Campaign {
  byStatus: { status: string; messages: number; segments: number; cost_cop: number }[];
}
interface RowError {
  rowNumber: number;
  phone: string | null;
  code: string;
  message: string;
}

export function CampaignDetail() {
  const { id } = useParams();
  const { data, error, reload } = useLoad(async () => {
    const [c, e] = await Promise.all([
      api.get<Detail>(`/v1/campaigns/${id}`),
      api.get<{ items: RowError[] }>(`/v1/campaigns/${id}/errors`),
    ]);
    return { campaign: c, errors: e.items };
  }, [id]);

  const active = data?.campaign.status === 'processing' || data?.campaign.byStatus.some((s) => ['queued', 'sent'].includes(s.status));
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => void reload(), 3000);
    return () => clearInterval(t);
  }, [active, reload]);

  if (error) return <Alert>{error}</Alert>;
  if (!data) return <p className="muted">Cargando…</p>;
  const c = data.campaign;
  const cost = c.byStatus.filter((s) => !['failed', 'cancelled'].includes(s.status)).reduce((a, s) => a + s.cost_cop, 0);

  const stop = async () => {
    if (!confirm('¿Detener la campaña? Los mensajes ya aceptados se seguirán enviando.')) return;
    try {
      await api.post(`/v1/campaigns/${c.id}/stop`);
      void reload();
    } catch (e) {
      alert(errorText(e));
    }
  };

  return (
    <>
      <p><Link to="/campanas">← Campañas</Link></p>
      <h1>{c.name} <Badge status={c.status} /></h1>
      {c.stopReason && <Alert>{c.stopReason}</Alert>}
      <Card
        title="Avance"
        actions={
          <>
            {c.status === 'processing' && <button onClick={stop}>Detener</button>}
            <button onClick={() => void api.download(`/v1/campaigns/${c.id}/export.csv`, `${c.name}.csv`)}>Descargar CSV</button>
          </>
        }
      >
        <Progress value={c.processedRows} total={c.totalRows} />
        <p>
          {fmtInt(c.processedRows)} de {fmtInt(c.totalRows)} filas procesadas · {fmtInt(c.accepted)} aceptadas · {fmtInt(c.rejected)} rechazadas · consumo {fmtMoney(cost)}
        </p>
        <p className="small muted">Creada {fmtDate(c.createdAt)}{c.finishedAt ? ` · terminó ${fmtDate(c.finishedAt)}` : ''}{c.scheduleAt ? ` · programada para ${fmtDate(c.scheduleAt)}` : ''}</p>
        <div className="stats">
          {c.byStatus.map((s) => (
            <div className="stat" key={s.status}>
              <div className="stat-label">{STATUS_LABEL[s.status] ?? s.status}</div>
              <div className="stat-value">{fmtInt(s.messages)}</div>
            </div>
          ))}
        </div>
      </Card>
      <Card title={`Filas rechazadas (${fmtInt(data.errors.length)})`}>
        {data.errors.length === 0 ? (
          <Empty>Ninguna fila fue rechazada.</Empty>
        ) : (
          <table>
            <thead><tr><th>Fila</th><th>Celular</th><th>Motivo</th></tr></thead>
            <tbody>
              {data.errors.map((e) => (
                <tr key={e.rowNumber}><td>{e.rowNumber}</td><td>{e.phone}</td><td>{e.message}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}

import { Link } from 'react-router-dom';
import { api, type Account, type Campaign, type DailyRow } from '../api';
import { fmtDate, fmtInt, fmtMoney, lastDays } from '../format';
import { Alert, Badge, Card, DailyBars, Empty, Progress, Stat, useLoad } from '../ui';

export function Dashboard() {
  const { data, error } = useLoad(async () => {
    const r = lastDays(14);
    const [account, daily, campaigns] = await Promise.all([
      api.get<Account>('/v1/account'),
      api.get<{ items: DailyRow[] }>(`/v1/reports/daily?from=${r.from}&to=${r.to}`),
      api.get<{ items: Campaign[] }>('/v1/campaigns'),
    ]);
    // Completa los días sin envíos para que la gráfica muestre los 14 días.
    const byDay = new Map(daily.items.map((d) => [d.day, d]));
    const days: DailyRow[] = [];
    for (let i = 13; i >= 0; i--) {
      const day = new Date(Date.now() - 5 * 3_600_000 - i * 86_400_000).toISOString().slice(0, 10);
      days.push(byDay.get(day) ?? { day, messages: 0, delivered: 0, failed: 0, pending: 0, segments: 0, costCop: 0 });
    }
    return { account, daily: days, campaigns: campaigns.items.slice(0, 5) };
  });

  if (error) return <Alert>{error}</Alert>;
  if (!data) return <p className="muted">Cargando…</p>;

  const t = data.daily.reduce(
    (a, r) => ({ messages: a.messages + r.messages, delivered: a.delivered + r.delivered, failed: a.failed + r.failed, cost: a.cost + r.costCop }),
    { messages: 0, delivered: 0, failed: 0, cost: 0 },
  );
  const finished = t.delivered + t.failed;
  const rate = finished ? `${Math.round((t.delivered / finished) * 100)}%` : '—';
  const smsLeft = Math.floor(data.account.balanceCop / data.account.smsPriceCop);

  return (
    <>
      <h1>Hola, {data.account.name}</h1>
      <div className="stats">
        <Stat label="Saldo disponible" value={fmtMoney(data.account.balanceCop)} hint={`Alcanza para ~${fmtInt(smsLeft)} SMS`} />
        <Stat label="Mensajes (14 días)" value={fmtInt(t.messages)} />
        <Stat label="Tasa de entrega" value={rate} hint={`${fmtInt(t.delivered)} entregados, ${fmtInt(t.failed)} fallidos`} />
        <Stat label="Consumo (14 días)" value={fmtMoney(t.cost)} />
      </div>
      <Card title="Envíos por día">
        <DailyBars rows={data.daily} />
        <div className="legend">
          <span className="dot ok" /> Entregados <span className="dot fail" /> Fallidos <span className="dot pending" /> Pendientes
        </div>
      </Card>
      <Card title="Campañas recientes" actions={<Link className="button primary" to="/campanas/nueva">Nueva campaña</Link>}>
        {data.campaigns.length === 0 ? (
          <Empty>Todavía no has creado campañas.</Empty>
        ) : (
          <table>
            <thead>
              <tr><th>Campaña</th><th>Estado</th><th>Avance</th><th>Creada</th></tr>
            </thead>
            <tbody>
              {data.campaigns.map((c) => (
                <tr key={c.id}>
                  <td><Link to={`/campanas/${c.id}`}>{c.name}</Link></td>
                  <td><Badge status={c.status} /></td>
                  <td><Progress value={c.processedRows} total={c.totalRows} /></td>
                  <td>{fmtDate(c.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}

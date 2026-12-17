import { Link } from 'react-router-dom';
import { api, type Campaign } from '../api';
import { fmtDate, fmtInt } from '../format';
import { Alert, Badge, Card, Empty, Progress, useLoad } from '../ui';

export function Campaigns() {
  const { data, error } = useLoad(() => api.get<{ items: Campaign[] }>('/v1/campaigns'));
  return (
    <>
      <h1>Campañas</h1>
      <Alert>{error}</Alert>
      <Card actions={<Link className="button primary" to="/campanas/nueva">Nueva campaña</Link>}>
        {!data ? (
          <p className="muted">Cargando…</p>
        ) : data.items.length === 0 ? (
          <Empty>Carga un Excel o CSV con tu base de contactos para enviar tu primera campaña.</Empty>
        ) : (
          <table>
            <thead>
              <tr><th>Campaña</th><th>Estado</th><th>Avance</th><th>Aceptados</th><th>Rechazados</th><th>Creada</th></tr>
            </thead>
            <tbody>
              {data.items.map((c) => (
                <tr key={c.id}>
                  <td><Link to={`/campanas/${c.id}`}>{c.name}</Link></td>
                  <td><Badge status={c.status} /></td>
                  <td>
                    <Progress value={c.processedRows} total={c.totalRows} />
                    <span className="small muted">{fmtInt(c.processedRows)} / {fmtInt(c.totalRows)}</span>
                  </td>
                  <td>{fmtInt(c.accepted)}</td>
                  <td>{fmtInt(c.rejected)}</td>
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

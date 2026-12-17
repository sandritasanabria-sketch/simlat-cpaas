import { api, type Account } from '../api';
import { fmtDate, fmtInt, fmtMoney } from '../format';
import { Alert, Card, Empty, Stat, useLoad } from '../ui';

interface LedgerItem {
  id: number;
  amountCop: number;
  reason: string;
  messageId: string | null;
  note: string | null;
  createdAt: string;
}

const REASON: Record<string, string> = {
  topup: 'Recarga',
  sms_charge: 'Envío de SMS',
  sms_refund: 'Devolución',
  adjustment: 'Ajuste',
};

export function Billing() {
  const { data, error } = useLoad(async () => {
    const [account, ledger] = await Promise.all([
      api.get<Account>('/v1/account'),
      api.get<{ items: LedgerItem[] }>('/v1/account/ledger?limit=200'),
    ]);
    return { account, ledger: ledger.items };
  });
  if (error) return <Alert>{error}</Alert>;
  if (!data) return <p className="muted">Cargando…</p>;
  return (
    <>
      <h1>Saldo</h1>
      <div className="stats">
        <Stat label="Saldo disponible" value={fmtMoney(data.account.balanceCop)} />
        <Stat label="Precio por SMS" value={fmtMoney(data.account.smsPriceCop)} />
        <Stat label="SMS disponibles" value={`~${fmtInt(Math.floor(data.account.balanceCop / data.account.smsPriceCop))}`} />
      </div>
      <p className="muted">Para recargar saldo, comunícate con tu asesor de SIMLAT.</p>
      <Card title="Movimientos">
        {data.ledger.length === 0 ? (
          <Empty>Sin movimientos.</Empty>
        ) : (
          <table>
            <thead><tr><th>Fecha</th><th>Concepto</th><th>Detalle</th><th className="right">Valor</th></tr></thead>
            <tbody>
              {data.ledger.map((l) => (
                <tr key={l.id}>
                  <td className="nowrap">{fmtDate(l.createdAt)}</td>
                  <td>{REASON[l.reason] ?? l.reason}</td>
                  <td className="small muted">{l.note ?? (l.messageId ? `Mensaje ${l.messageId.slice(0, 8)}` : '')}</td>
                  <td className={`right ${l.amountCop < 0 ? 'neg' : 'pos'}`}>{fmtMoney(l.amountCop)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}

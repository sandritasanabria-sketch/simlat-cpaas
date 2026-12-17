import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ApiFailure } from './api';
import { STATUS_LABEL, fmtInt } from './format';

export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setData(await fn());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, loading, reload, setData };
}

export function errorText(e: unknown) {
  if (e instanceof ApiFailure) return e.message;
  return e instanceof Error ? e.message : String(e);
}

export function Badge({ status }: { status: string }) {
  return <span className={`badge badge-${status}`}>{STATUS_LABEL[status] ?? status}</span>;
}

export function Card({ title, children, actions }: { title?: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="card">
      {(title || actions) && (
        <header className="card-head">
          {title && <h2>{title}</h2>}
          {actions && <div className="actions">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {hint && <div className="stat-hint">{hint}</div>}
    </div>
  );
}

export function Alert({ kind = 'error', children }: { kind?: 'error' | 'info' | 'ok'; children: ReactNode }) {
  if (!children) return null;
  return <div className={`alert alert-${kind}`}>{children}</div>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}

export function Progress({ value, total }: { value: number; total: number }) {
  const pct = total ? Math.round((value / total) * 100) : 0;
  return (
    <div className="progress" title={`${pct}%`}>
      <div className="progress-bar" style={{ width: `${pct}%` }} />
    </div>
  );
}

/** Barras apiladas por día: entregados y fallidos (pendientes en gris). */
export function DailyBars({ rows }: { rows: { day: string; delivered: number; failed: number; pending: number }[] }) {
  if (!rows.some((r) => r.delivered + r.failed + r.pending > 0)) return <Empty>Aún no hay envíos en este periodo.</Empty>;
  const max = Math.max(...rows.map((r) => r.delivered + r.failed + r.pending), 1);
  const w = 720;
  const h = 200;
  const pad = 28;
  const bw = Math.min(36, (w - pad * 2) / rows.length - 6);
  const step = (w - pad * 2) / rows.length;
  const y = (v: number) => ((h - 40) * v) / max;
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="chart" role="img" aria-label="Mensajes por día">
      <line x1={pad} x2={w - pad} y1={h - 24} y2={h - 24} className="axis" />
      {rows.map((r, i) => {
        const x = pad + i * step + (step - bw) / 2;
        let base = h - 24;
        const seg = (v: number, cls: string) => {
          const hh = y(v);
          base -= hh;
          return hh > 0 ? <rect key={cls} x={x} y={base} width={bw} height={hh} className={cls} /> : null;
        };
        return (
          <g key={r.day}>
            <title>{`${r.day}: ${fmtInt(r.delivered)} entregados, ${fmtInt(r.failed)} fallidos, ${fmtInt(r.pending)} pendientes`}</title>
            {seg(r.delivered, 'bar-ok')}
            {seg(r.failed, 'bar-fail')}
            {seg(r.pending, 'bar-pending')}
            <text x={x + bw / 2} y={h - 8} textAnchor="middle" className="tick">
              {r.day.slice(8)}/{r.day.slice(5, 7)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

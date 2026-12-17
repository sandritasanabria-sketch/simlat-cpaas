import { useMemo, useState, type DragEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, type Campaign, type Sender, type Template } from '../api';
import { CATEGORY_LABEL, fmtInt, fmtMoney, fmtPhone } from '../format';
import { Alert, Card, errorText, useLoad } from '../ui';

interface UploadResult {
  uploadId: string;
  fileName: string;
  columns: string[];
  rowCount: number;
  sample: Record<string, string>[];
  suggestedPhoneColumn: string | null;
}

interface Preview {
  totalRows: number;
  invalidPhones: number;
  renderErrors: number;
  estimatedSegments: number;
  estimatedCostCop: number;
  balanceCop: number;
  category: string;
  samples: { row: number; to: string | null; text: string; segments: number; encoding: string }[];
}

export function NewCampaign() {
  const navigate = useNavigate();
  const lists = useLoad(async () => {
    const [t, s] = await Promise.all([
      api.get<{ items: Template[] }>('/v1/templates'),
      api.get<{ items: Sender[] }>('/v1/senders'),
    ]);
    return { templates: t.items.filter((x) => x.status === 'approved'), senders: s.items.filter((x) => x.status === 'approved') };
  });

  const [upload, setUpload] = useState<UploadResult | null>(null);
  const [name, setName] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [sender, setSender] = useState('');
  const [phoneColumn, setPhoneColumn] = useState('');
  const [variableMap, setVariableMap] = useState<Record<string, string>>({});
  const [scheduleAt, setScheduleAt] = useState('');
  const [outsideHours, setOutsideHours] = useState<'defer' | 'reject'>('defer');
  const [transliterate, setTransliterate] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);

  const template = useMemo(() => lists.data?.templates.find((t) => t.id === templateId), [lists.data, templateId]);

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    setPreview(null);
    try {
      const res = await api.upload<UploadResult>('/v1/campaigns/uploads', file);
      setUpload(res);
      setPhoneColumn(res.suggestedPhoneColumn ?? '');
      if (!name) setName(file.name.replace(/\.(xlsx|csv|txt)$/i, ''));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const chooseTemplate = (id: string) => {
    setTemplateId(id);
    setPreview(null);
    const t = lists.data?.templates.find((x) => x.id === id);
    if (!t || !upload) return;
    // Asocia automáticamente variables con columnas del mismo nombre.
    const auto: Record<string, string> = {};
    for (const v of t.variables) {
      const col = upload.columns.find((c) => c.toLowerCase().trim() === v.toLowerCase());
      if (col) auto[v] = col;
    }
    setVariableMap(auto);
  };

  const payload = () => ({
    uploadId: upload!.uploadId,
    templateId,
    sender,
    phoneColumn,
    variableMap,
    outsideHours,
    transliterate,
    scheduleAt: scheduleAt ? new Date(scheduleAt).toISOString() : undefined,
  });

  const ready = upload && templateId && sender && phoneColumn && (template?.variables ?? []).every((v) => variableMap[v]);

  const runPreview = async () => {
    setBusy(true);
    setError(null);
    try {
      setPreview(await api.post<Preview>('/v1/campaigns/preview', payload()));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const launch = async () => {
    setBusy(true);
    setError(null);
    try {
      const c = await api.post<Campaign>('/v1/campaigns', { ...payload(), name });
      navigate(`/campanas/${c.id}`);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    void onFile(e.dataTransfer.files[0]);
  };

  return (
    <>
      <h1>Nueva campaña</h1>
      <Alert>{error ?? lists.error}</Alert>

      <Card title="1. Base de contactos">
        <label
          className={`dropzone ${dragging ? 'over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
          <input type="file" accept=".xlsx,.csv,.txt" hidden onChange={(e) => void onFile(e.target.files?.[0])} />
          {upload ? (
            <>
              <strong>{upload.fileName}</strong>
              <span>{fmtInt(upload.rowCount)} filas · columnas: {upload.columns.join(', ')}</span>
              <span className="small muted">Haz clic para cambiar el archivo</span>
            </>
          ) : (
            <>
              <strong>Arrastra aquí tu archivo Excel (.xlsx) o CSV</strong>
              <span className="small muted">La primera fila debe tener los nombres de las columnas. Máximo 100.000 filas.</span>
            </>
          )}
        </label>
        {upload && (
          <div className="table-scroll">
            <table>
              <thead><tr>{upload.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
              <tbody>
                {upload.sample.map((r, i) => (
                  <tr key={i}>{upload.columns.map((c) => <td key={c}>{r[c]}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {upload && lists.data && (
        <Card title="2. Mensaje y columnas">
          <div className="grid2">
            <label>
              Nombre de la campaña
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label>
              Columna del celular
              <select value={phoneColumn} onChange={(e) => { setPhoneColumn(e.target.value); setPreview(null); }}>
                <option value="">Selecciona…</option>
                {upload.columns.map((c) => <option key={c}>{c}</option>)}
              </select>
            </label>
            <label>
              Plantilla aprobada
              <select value={templateId} onChange={(e) => chooseTemplate(e.target.value)}>
                <option value="">Selecciona…</option>
                {lists.data.templates.map((t) => (
                  <option key={t.id} value={t.id}>{t.name} ({CATEGORY_LABEL[t.category]})</option>
                ))}
              </select>
            </label>
            <label>
              Remitente
              <select value={sender} onChange={(e) => { setSender(e.target.value); setPreview(null); }}>
                <option value="">Selecciona…</option>
                {lists.data.senders.map((s) => <option key={s.id}>{s.value}</option>)}
              </select>
            </label>
          </div>
          {lists.data.templates.length === 0 && <Alert kind="info">No tienes plantillas aprobadas. Crea una en Plantillas y espera la aprobación de SIMLAT.</Alert>}
          {template && (
            <>
              <p className="template-body">{template.body}</p>
              {template.variables.length > 0 && (
                <div className="grid2">
                  {template.variables.map((v) => (
                    <label key={v}>
                      Columna para {'{{'}{v}{'}}'}
                      <select value={variableMap[v] ?? ''} onChange={(e) => { setVariableMap({ ...variableMap, [v]: e.target.value }); setPreview(null); }}>
                        <option value="">Selecciona…</option>
                        {upload.columns.map((c) => <option key={c}>{c}</option>)}
                      </select>
                    </label>
                  ))}
                </div>
              )}
            </>
          )}
          <div className="grid2">
            <label>
              Programar envío (opcional, hora de Colombia)
              <input type="datetime-local" value={scheduleAt} onChange={(e) => setScheduleAt(e.target.value)} />
            </label>
            <label>
              Si cae fuera del horario permitido
              <select value={outsideHours} onChange={(e) => setOutsideHours(e.target.value as 'defer' | 'reject')}>
                <option value="defer">Enviar en la siguiente hora permitida</option>
                <option value="reject">No enviar</option>
              </select>
            </label>
          </div>
          <label className="check">
            <input type="checkbox" checked={transliterate} onChange={(e) => { setTransliterate(e.target.checked); setPreview(null); }} />
            Quitar tildes (á, í, ó, ú) para que cada SMS admita 160 caracteres y cueste menos
          </label>
          <p className="small muted">
            Marketing y cobranza solo salen de lunes a viernes de 7:00 a 19:00 y sábados de 8:00 a 15:00, sin domingos ni festivos (Ley 2300 de 2023).
          </p>
          <button className="primary" disabled={!ready || busy} onClick={runPreview}>
            Revisar antes de enviar
          </button>
        </Card>
      )}

      {preview && (
        <Card title="3. Confirmar">
          <div className="stats">
            <div className="stat"><div className="stat-label">Filas</div><div className="stat-value">{fmtInt(preview.totalRows)}</div></div>
            <div className="stat"><div className="stat-label">Números inválidos</div><div className="stat-value">{fmtInt(preview.invalidPhones)}</div></div>
            <div className="stat"><div className="stat-label">SMS a cobrar</div><div className="stat-value">{fmtInt(preview.estimatedSegments)}</div></div>
            <div className="stat"><div className="stat-label">Costo estimado</div><div className="stat-value">{fmtMoney(preview.estimatedCostCop)}</div></div>
          </div>
          {preview.estimatedCostCop > preview.balanceCop && (
            <Alert>Tu saldo ({fmtMoney(preview.balanceCop)}) no alcanza: la campaña se detendrá cuando se acabe.</Alert>
          )}
          <p className="small muted">El costo final puede ser menor: no se cobran números en la lista de exclusión ni los mensajes que el operador no entregue.</p>
          <h3>Así se verán los mensajes</h3>
          {preview.samples.map((s) => (
            <div className="sms" key={s.row}>
              <div className="sms-meta">Fila {s.row} · {s.to ? fmtPhone(s.to) : 'número inválido'} · {s.segments} SMS ({s.encoding})</div>
              {s.text}
            </div>
          ))}
          <button className="primary" disabled={busy || !name} onClick={launch}>
            {busy ? 'Enviando…' : `Enviar campaña a ${fmtInt(preview.totalRows - preview.invalidPhones)} contactos`}
          </button>
        </Card>
      )}
    </>
  );
}

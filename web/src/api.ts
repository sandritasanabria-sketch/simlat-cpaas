// Cliente de la API. La llave del cliente y el token de administración se guardan solo en la pestaña (sessionStorage).

export class ApiFailure extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

const KEY = 'simlat.apiKey';
const ADMIN = 'simlat.adminToken';

export const session = {
  get apiKey() {
    return sessionStorage.getItem(KEY);
  },
  set apiKey(v: string | null) {
    v ? sessionStorage.setItem(KEY, v) : sessionStorage.removeItem(KEY);
  },
  get adminToken() {
    return sessionStorage.getItem(ADMIN);
  },
  set adminToken(v: string | null) {
    v ? sessionStorage.setItem(ADMIN, v) : sessionStorage.removeItem(ADMIN);
  },
};

async function request<T>(path: string, init: RequestInit & { admin?: boolean } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.admin) headers.set('x-admin-token', session.adminToken ?? '');
  else headers.set('authorization', `Bearer ${session.apiKey ?? ''}`);
  if (init.body && !(init.body instanceof FormData)) headers.set('content-type', 'application/json');
  const res = await fetch(path, { ...init, headers });
  if (res.status === 204) return undefined as T;
  const isJson = res.headers.get('content-type')?.includes('application/json');
  const data = isJson ? await res.json() : await res.text();
  if (!res.ok) {
    const err = (data as { error?: { code: string; message: string } })?.error;
    throw new ApiFailure(res.status, err?.code ?? 'ERROR', err?.message ?? `Error ${res.status}`);
  }
  return data as T;
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown) => request<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) }),
  put: <T>(path: string, body: unknown) => request<T>(path, { method: 'PUT', body: JSON.stringify(body) }),
  del: <T>(path: string) => request<T>(path, { method: 'DELETE' }),
  upload: <T>(path: string, file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return request<T>(path, { method: 'POST', body: fd });
  },
  admin: {
    get: <T>(path: string) => request<T>(path, { admin: true }),
    post: <T>(path: string, body?: unknown) =>
      request<T>(path, { method: 'POST', admin: true, body: body === undefined ? undefined : JSON.stringify(body) }),
  },
  /** Descarga un archivo autenticado (CSV) y lo guarda en el equipo. */
  async download(path: string, fileName: string) {
    const res = await fetch(path, { headers: { authorization: `Bearer ${session.apiKey ?? ''}` } });
    if (!res.ok) throw new ApiFailure(res.status, 'DOWNLOAD', 'No se pudo descargar el archivo');
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
  },
};

// ---- Tipos de la API ----
export type Category = 'transactional' | 'marketing' | 'collection';
export type MessageStatus = 'scheduled' | 'queued' | 'sent' | 'delivered' | 'failed' | 'cancelled';

export interface Account {
  id: string;
  name: string;
  nit: string | null;
  status: 'active' | 'suspended';
  balanceCop: number;
  smsPriceCop: number;
  webhookUrl: string | null;
  createdAt: string;
}
export interface Template {
  id: string;
  name: string;
  category: Category;
  body: string;
  variables: string[];
  status: 'pending' | 'approved' | 'rejected';
  rejectionReason: string | null;
  createdAt: string;
}
export interface Sender {
  id: string;
  value: string;
  type: 'short_code' | 'alphanumeric';
  status: string;
}
export interface Message {
  id: string;
  to: string;
  sender: string;
  category: Category;
  body: string;
  encoding: string;
  segments: number;
  priceCop: number;
  status: MessageStatus;
  sendAt: string;
  clientRef: string | null;
  errorCode: string | null;
  createdAt: string;
  doneAt: string | null;
}
export interface Campaign {
  id: string;
  name: string;
  templateId: string;
  sender: string;
  status: 'processing' | 'done' | 'stopped';
  totalRows: number;
  processedRows: number;
  accepted: number;
  rejected: number;
  stopReason: string | null;
  scheduleAt: string | null;
  createdAt: string;
  finishedAt: string | null;
}
export interface DailyRow {
  day: string;
  messages: number;
  delivered: number;
  failed: number;
  pending: number;
  segments: number;
  costCop: number;
}

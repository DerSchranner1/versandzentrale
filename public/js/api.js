// Zugriff auf die REST-API
export class ApiError extends Error {
  constructor(message, status, details) { super(message); this.status = status; this.details = details; }
}

let onAuthError = () => {};
export function setAuthHandler(fn) { onAuthError = fn; }

export async function api(method, path, body) {
  const res = await fetch(`/api/v1${path}`, {
    method,
    headers: { 'X-Requested-With': 'versandzentrale', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  let data = null;
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('json')) data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new ApiError(data?.error || `Fehler ${res.status}`, res.status, data?.details);
    if (res.status === 401 && !path.startsWith('/auth/')) onAuthError('login');
    if (res.status === 403 && data?.details?.code === 'PASSWORD_CHANGE_REQUIRED') onAuthError('password');
    throw err;
  }
  return data;
}

export const get = (p) => api('GET', p);
export const post = (p, b = {}) => api('POST', p, b);
export const put = (p, b = {}) => api('PUT', p, b);
export const del = (p) => api('DELETE', p);

export function qs(obj) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(obj)) if (v !== undefined && v !== null && v !== '') p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
}

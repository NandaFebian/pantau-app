// Klien HTTP tunggal untuk semua panggilan ke backend Express.
// Token JWT disimpan di localStorage dengan key yang sama seperti UI lama ('dvr_token'),
// jadi user yang sudah login di UI lama tidak perlu login ulang.

const TOKEN_KEY = 'dvr_token';

let token: string = localStorage.getItem(TOKEN_KEY) || '';
const unauthorizedListeners = new Set<() => void>();

export function getToken() {
  return token;
}

export function setToken(next: string) {
  token = next;
  if (next) localStorage.setItem(TOKEN_KEY, next);
  else localStorage.removeItem(TOKEN_KEY);
}

export function onUnauthorized(fn: () => void) {
  unauthorizedListeners.add(fn);
  return () => unauthorizedListeners.delete(fn);
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

type Opts = {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
};

export async function api<T = unknown>(path: string, opts: Opts = {}): Promise<T> {
  const isRaw = opts.body instanceof Blob || opts.body instanceof ArrayBuffer;
  const res = await fetch(path, {
    method: opts.method || (opts.body !== undefined ? 'POST' : 'GET'),
    signal: opts.signal,
    headers: {
      ...(isRaw ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...opts.headers,
    },
    body: opts.body === undefined ? undefined : isRaw ? (opts.body as BodyInit) : JSON.stringify(opts.body),
  });

  let data: unknown = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    const msg = (data as { error?: string } | null)?.error || `Permintaan gagal (HTTP ${res.status})`;
    // 401 = token hilang/user nonaktif, 403 dengan pesan token = token kadaluarsa
    if (res.status === 401 || (res.status === 403 && /token/i.test(msg))) {
      unauthorizedListeners.forEach((fn) => fn());
    }
    throw new ApiError(msg, res.status);
  }
  return data as T;
}

/** URL yang dipakai langsung di <img>/<iframe> (tidak bisa kirim header) → token via query. */
export function authUrl(path: string, params: Record<string, string | number | undefined> = {}) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') sp.set(k, String(v));
  sp.set('token', token);
  return `${path}${path.includes('?') ? '&' : '?'}${sp.toString()}`;
}

export function thumbnailUrl(dvrId: number, ch: number, bust?: number | string) {
  return authUrl(`/api/dvr/${dvrId}/cameras/${ch}/thumbnail`, { t: bust });
}

export function liveFrameUrl(dvrId: number, ch: number) {
  return authUrl(`/api/dvr/${dvrId}/cameras/${ch}/live-frame`, { _: Date.now() });
}

/** WebSocket Live View go2rtc (MSE), lihat server/lib/go2rtcProxy.js. */
export function liveWsUrl(dvrId: number, ch: number) {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${authUrl('/api/live/ws', { dvr: dvrId, ch })}`;
}

export function liveStreamUrl(dvrId: number, ch: number) {
  return authUrl(`/api/dvr/${dvrId}/cameras/${ch}/stream`, { fps: 10, q: 5 });
}

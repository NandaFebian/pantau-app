import { clsx, type ClassValue } from 'clsx';

export const cn = (...v: ClassValue[]) => clsx(v);

/** Durasi sejak timestamp SQLite 'YYYY-MM-DD HH:MM:SS' (localtime) → "2 hari 3 jam". */
export function timeSince(dateStr?: string | null) {
  if (!dateStr) return '-';
  const then = new Date(dateStr.replace(' ', 'T'));
  if (Number.isNaN(then.getTime())) return dateStr;
  const mins = Math.floor(Math.max(0, Date.now() - then.getTime()) / 60000);
  if (mins < 1) return 'baru saja';
  if (mins < 60) return `${mins} menit`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} jam${mins % 60 ? ` ${mins % 60} menit` : ''}`;
  const days = Math.floor(hours / 24);
  return `${days} hari${hours % 24 ? ` ${hours % 24} jam` : ''}`;
}

export function formatBytes(bytes?: number | null) {
  const b = Number(bytes) || 0;
  if (b < 1024) return `${b} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = b / 1024;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val.toFixed(val >= 100 ? 1 : 2)} ${units[i]}`;
}

export function formatMb(mb?: number | null) {
  if (!mb) return '-';
  return mb >= 1024 ? `${(mb / 1024).toFixed(0)} GB` : `${mb} MB`;
}

export function formatShortDate(iso?: string | null) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function formatOffset(diffSeconds: number) {
  const abs = Math.abs(diffSeconds);
  let s: string;
  if (abs < 60) s = `${abs} dtk`;
  else {
    const m = Math.floor(abs / 60);
    const r = abs % 60;
    s = r ? `${m}m ${r}s` : `${m}m`;
  }
  const sign = diffSeconds > 0 ? '+' : diffSeconds < 0 ? '−' : '';
  return `${sign}${s}`;
}

export function formatWitaClock(deviceTime?: string | null) {
  if (!deviceTime) return '';
  const dt = new Date(deviceTime);
  if (Number.isNaN(dt.getTime())) return '';
  return (
    dt
      .toLocaleTimeString('id-ID', { timeZone: 'Asia/Makassar', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
      .replace(/\./g, ':') + ' WITA'
  );
}

export const nowTime = () => new Date().toLocaleTimeString('id-ID');
export const num = (n?: number | null) => (n ?? 0).toLocaleString('id-ID');

export function initials(name?: string) {
  return (name || '?')
    .split(' ')
    .map((n) => n[0])
    .join('')
    .substring(0, 2)
    .toUpperCase();
}

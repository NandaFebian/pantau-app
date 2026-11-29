import type { Disk, Dvr } from '@/lib/types';

export type SortMode = 'default' | 'error' | 'status-offline' | 'status' | 'time-asc' | 'time-desc' | 'name-asc';

export const SORT_OPTIONS: Array<{ value: SortMode; label: string }> = [
  { value: 'default', label: 'Urutan default (per lokasi)' },
  { value: 'error', label: 'Error / bermasalah dahulu' },
  { value: 'status-offline', label: 'Offline dahulu' },
  { value: 'status', label: 'Online dahulu' },
  { value: 'time-asc', label: 'Selisih waktu: terkecil' },
  { value: 'time-desc', label: 'Selisih waktu: terbesar' },
  { value: 'name-asc', label: 'Nama DVR (A–Z)' },
];

/** Mode yang menampilkan satu tabel gabungan (bukan per lokasi). */
export const FLAT_MODES: SortMode[] = ['error', 'status-offline', 'status', 'time-asc', 'time-desc'];

const hasTime = (d: Dvr) => d.time_diff_seconds !== null && d.time_diff_seconds !== undefined;

/** Skor keparahan (kecil = paling bermasalah). */
export function errorScore(d: Dvr, disks: Disk[]) {
  if (d.status === 'offline') return 0;
  if (!d.status || d.status === 'unknown') return 1;
  if (disks.some((x) => x.status && x.status !== 'ok' && x.status !== 'notexist')) return 2;
  const total = d.camera_count || 0;
  if (total > 0 && (d.online_cameras || 0) < total) return 3;
  if (hasTime(d) && Math.abs(d.time_diff_seconds!) > 300) return 4;
  return 5;
}

export function sortDvrs(list: Dvr[], mode: SortMode, storage: Record<string, Disk[]>) {
  if (mode === 'default') return list;
  const s = [...list];
  const byTime = (dir: 1 | -1) => (a: Dvr, b: Dvr) => {
    if (hasTime(a) !== hasTime(b)) return hasTime(a) ? -1 : 1;
    if (!hasTime(a)) return 0;
    return dir * (Math.abs(a.time_diff_seconds!) - Math.abs(b.time_diff_seconds!));
  };
  const isOff = (d: Dvr) => d.status === 'offline' || !d.status || d.status === 'unknown';
  switch (mode) {
    case 'time-asc':
      return s.sort(byTime(1));
    case 'time-desc':
      return s.sort(byTime(-1));
    case 'name-asc':
      return s.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    case 'status':
      return s.sort((a, b) => Number(b.status === 'online') - Number(a.status === 'online'));
    case 'status-offline':
      return s.sort((a, b) => Number(isOff(b)) - Number(isOff(a)));
    case 'error':
      return s.sort((a, b) => errorScore(a, storage[a.id] || []) - errorScore(b, storage[b.id] || []) || (a.name || '').localeCompare(b.name || ''));
  }
  return s;
}

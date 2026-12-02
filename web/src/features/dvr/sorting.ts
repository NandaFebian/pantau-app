import type { Disk, Dvr } from '@/lib/types';

/** Kolom tabel DVR yang bisa diurutkan lewat klik header. */
export type ColKey = 'name' | 'address' | 'protocol' | 'cameras' | 'status' | 'time' | 'hdd' | 'recording';
export type SortDir = 'asc' | 'desc';
export type SortMode = 'default' | 'error' | `${ColKey}-${SortDir}`;

export const COL_LABELS: Record<ColKey, string> = {
  name: 'Nama DVR',
  address: 'Alamat IP',
  protocol: 'Protokol',
  cameras: 'Kamera online',
  status: 'Status',
  time: 'Selisih waktu',
  hdd: 'Pemakaian HDD',
  recording: 'Retensi rekaman',
};

export const SORT_OPTIONS: Array<{ value: SortMode; label: string }> = [
  { value: 'default', label: 'Urutan default (per lokasi)' },
  { value: 'error', label: 'Error / bermasalah dahulu' },
  { value: 'status-asc', label: 'Offline dahulu' },
  { value: 'status-desc', label: 'Online dahulu' },
  { value: 'time-asc', label: 'Selisih waktu: terkecil' },
  { value: 'time-desc', label: 'Selisih waktu: terbesar' },
  { value: 'name-asc', label: 'Nama DVR (A–Z)' },
];

export function parseCol(mode: SortMode): { key: ColKey; dir: SortDir } | null {
  const m = /^(\w+)-(asc|desc)$/.exec(mode);
  return m ? { key: m[1] as ColKey, dir: m[2] as SortDir } : null;
}

/** Label untuk judul tabel gabungan / opsi dropdown. */
export function sortLabel(mode: SortMode) {
  const preset = SORT_OPTIONS.find((o) => o.value === mode);
  if (preset) return preset.label;
  const c = parseCol(mode)!;
  return `${COL_LABELS[c.key]} (${c.dir === 'asc' ? 'naik' : 'turun'})`;
}

/** Klik header: kolom baru mulai naik, klik lagi membalik arah. */
export const nextSort = (cur: SortMode, key: ColKey): SortMode => (cur === `${key}-asc` ? `${key}-desc` : `${key}-asc`);

const hasTime = (d: Dvr) => d.time_diff_seconds !== null && d.time_diff_seconds !== undefined;

export const hasHddProblem = (disks: Disk[]) => disks.some((x) => x.status && x.status !== 'ok' && x.status !== 'notexist');
export const hasCameraOffline = (d: Dvr) => (d.camera_count || 0) > 0 && (d.online_cameras || 0) < (d.camera_count || 0);
export const hasTimeDrift = (d: Dvr) => hasTime(d) && Math.abs(d.time_diff_seconds!) > 300;

/** Skor keparahan (kecil = paling bermasalah). */
export function errorScore(d: Dvr, disks: Disk[]) {
  if (d.status === 'offline') return 0;
  if (!d.status || d.status === 'unknown') return 1;
  if (hasHddProblem(disks)) return 2;
  if (hasCameraOffline(d)) return 3;
  if (hasTimeDrift(d)) return 4;
  return 5;
}

export type QuickFilter = 'all' | 'dvr-offline' | 'cam-offline' | 'hdd' | 'time';

export const QUICK_FILTERS: { value: Exclude<QuickFilter, 'all'>; label: string; match: (d: Dvr, disks: Disk[]) => boolean }[] = [
  { value: 'dvr-offline', label: 'DVR offline', match: (d) => d.status === 'offline' },
  { value: 'cam-offline', label: 'Kamera offline', match: (d) => d.status === 'online' && hasCameraOffline(d) },
  { value: 'hdd', label: 'HDD bermasalah', match: (_d, disks) => hasHddProblem(disks) },
  { value: 'time', label: 'Jam selisih >5 mnt', match: (d) => hasTimeDrift(d) },
];

const STATUS_RANK: Record<string, number> = { offline: 0, unknown: 1, online: 2 };

/** IPv4 dipad per oktet agar urut numerik (10.0.0.9 < 10.0.0.10). */
const ipKey = (d: Dvr) => `${(d.ip_address || '').split('.').map((n) => n.padStart(3, '0')).join('.')}:${String(d.port || 0).padStart(5, '0')}`;

/** HDD terburuk per DVR: rusak = 101, selain itu persen terpakai. */
function hddKey(disks: Disk[]) {
  const vals = disks
    .filter((x) => x.status !== 'notexist')
    .map((x) => (x.status !== 'ok' ? 101 : x.capacity_mb ? ((x.capacity_mb - x.free_space_mb) / x.capacity_mb) * 100 : 0));
  return vals.length ? Math.max(...vals) : null;
}

/** Nilai urut per kolom; null = belum ada data, selalu di bawah. */
const COL_VALUE: Record<ColKey, (d: Dvr, disks: Disk[]) => number | string | null> = {
  name: (d) => (d.name || '').toLowerCase(),
  address: ipKey,
  protocol: (d) => d.protocol || 'auto',
  cameras: (d) => {
    const n = d.installed_cameras || d.channel_count || 0;
    return n ? (d.online_cameras || 0) / n : null;
  },
  status: (d) => STATUS_RANK[d.status || 'unknown'],
  time: (d) => (hasTime(d) ? Math.abs(d.time_diff_seconds!) : null),
  hdd: (_d, disks) => hddKey(disks),
  recording: (d) => d.retention_days ?? null,
};

const byName = (a: Dvr, b: Dvr) => (a.name || '').localeCompare(b.name || '');

export function sortDvrs(list: Dvr[], mode: SortMode, storage: Record<string, Disk[]>) {
  if (mode === 'default') return list;
  const s = [...list];
  if (mode === 'error') return s.sort((a, b) => errorScore(a, storage[a.id] || []) - errorScore(b, storage[b.id] || []) || byName(a, b));
  const { key, dir } = parseCol(mode)!;
  const sign = dir === 'asc' ? 1 : -1;
  const val = COL_VALUE[key];
  return s.sort((a, b) => {
    const va = val(a, storage[a.id] || []);
    const vb = val(b, storage[b.id] || []);
    if (va === null || vb === null) return va === vb ? byName(a, b) : va === null ? 1 : -1;
    const c = typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb), undefined, { numeric: true });
    return sign * c || byName(a, b);
  });
}

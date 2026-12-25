import { useSyncExternalStore } from 'react';
import { api } from '@/lib/api';

/**
 * Store kecil di luar React untuk state per-kamera yang harus sinkron di
 * semua tempat (kartu di Tabel DVR, Galeri, dan modal preview):
 *  - src snapshot terbaru setelah refresh (tanpa token: store ini tetap hidup setelah ganti akun)
 *  - waktu snapshot terakhir
 *  - nama kamera setelah di-edit
 *  - status "sedang memuat"
 */
export interface CamOverride {
  src?: string;
  at?: string;
  name?: string;
  loading?: boolean;
  failed?: boolean;
}

const state = new Map<string, CamOverride>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const camKey = (dvrId: number, ch: number) => `${dvrId}-${ch}`;

export function patchCam(key: string, patch: CamOverride) {
  state.set(key, { ...state.get(key), ...patch });
  emit();
}

export function useCamOverride(key: string): CamOverride | undefined {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state.get(key),
  );
}

interface RefreshRes {
  thumbnail_url: string;
  last_thumbnail_at: string;
}

/** Ambil snapshot baru langsung dari DVR. Melempar error kalau gagal. */
export async function refreshSnapshot(dvrId: number, ch: number) {
  const key = camKey(dvrId, ch);
  patchCam(key, { loading: true, failed: false });
  try {
    const res = await api<RefreshRes>(`/api/dvr/${dvrId}/cameras/${ch}/refresh-thumbnail`, { method: 'POST' });
    patchCam(key, { loading: false, src: `${res.thumbnail_url}&_t=${Date.now()}`, at: res.last_thumbnail_at });
    return res;
  } catch (err) {
    patchCam(key, { loading: false, failed: true });
    throw err;
  }
}

/* ---- Antrian auto-snapshot saat kartu kamera terlihat (satu per satu, jeda 250ms) ---- */
const queue: Array<{ dvrId: number; ch: number }> = [];
const queued = new Set<string>();
let busy = false;

export function queueAutoSnapshot(dvrId: number, ch: number) {
  const key = camKey(dvrId, ch);
  if (queued.has(key)) return;
  queued.add(key);
  patchCam(key, { loading: true });
  queue.push({ dvrId, ch });
  pump();
}

async function pump() {
  if (busy || !queue.length) return;
  busy = true;
  const item = queue.shift()!;
  try {
    await refreshSnapshot(item.dvrId, item.ch);
  } catch {
    /* kartu menampilkan "snapshot belum ada" */
  } finally {
    busy = false;
    setTimeout(pump, 250);
  }
}

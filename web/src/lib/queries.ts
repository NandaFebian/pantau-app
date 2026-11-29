import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import type { BandwidthDay, Disk, Dvr, JobStatus, Location, Region, Role, Stats } from './types';

/* Query key terpusat — memudahkan invalidasi silang antar halaman. */
export const qk = {
  stats: ['stats'] as const,
  bandwidth: ['bandwidth'] as const,
  dvrs: (regionId?: string) => ['dvrs', regionId || 'all'] as const,
  dvrsAll: ['dvrs'] as const,
  storage: ['storage-all'] as const,
  timeStatus: ['time-status'] as const,
  regions: ['regions'] as const,
  locations: ['locations'] as const,
  roles: ['roles'] as const,
  users: ['users'] as const,
  cameras: (dvrId: number) => ['cameras', dvrId] as const,
  gallery: ['gallery'] as const,
};

export const useStats = () => useQuery({ queryKey: qk.stats, queryFn: () => api<Stats>('/api/dvr/stats'), refetchInterval: 60_000 });

export const useBandwidth = () =>
  useQuery({
    queryKey: qk.bandwidth,
    queryFn: () => api<{ today: BandwidthDay; history: BandwidthDay[] }>('/api/dvr/bandwidth-stats?days=7'),
    refetchInterval: 60_000,
  });

export const useDvrs = (regionId?: string) =>
  useQuery({ queryKey: qk.dvrs(regionId), queryFn: () => api<Dvr[]>('/api/dvr' + (regionId ? `?region_id=${regionId}` : '')) });

export const useStorageAll = () => useQuery({ queryKey: qk.storage, queryFn: () => api<Record<string, Disk[]>>('/api/dvr/storage-all') });

export const useTimeStatus = () =>
  useQuery({
    queryKey: qk.timeStatus,
    queryFn: () => api<{ devices: Array<{ time_diff_seconds: number | null }> }>('/api/dvr/time-status'),
  });

export const useRegions = () => useQuery({ queryKey: qk.regions, queryFn: () => api<Region[]>('/api/dvr/regions'), staleTime: 5 * 60_000 });
export const useLocations = () => useQuery({ queryKey: qk.locations, queryFn: () => api<Location[]>('/api/locations'), staleTime: 60_000 });
export const useRoles = (enabled = true) => useQuery({ queryKey: qk.roles, queryFn: () => api<Role[]>('/api/roles'), enabled });

/** Invalidasi semua data yang terdampak oleh perubahan status DVR. */
export function useRefreshDvrData() {
  const qc = useQueryClient();
  return useCallback(() => {
    qc.invalidateQueries({ queryKey: qk.dvrsAll });
    qc.invalidateQueries({ queryKey: qk.storage });
    qc.invalidateQueries({ queryKey: qk.timeStatus });
    qc.invalidateQueries({ queryKey: qk.stats });
  }, [qc]);
}

/**
 * Pola "mulai job di background → poll status tiap 1.5 detik" yang dipakai
 * ping-all, sync-time-all, check-recording-all, dan bulk NTP push.
 * Otomatis melanjutkan polling kalau job masih berjalan saat halaman dibuka.
 */
export function useBackgroundJob<S extends JobStatus>(
  statusPath: string,
  { onTick, onDone, resumeOnMount = true }: { onTick?: (s: S, tick: number) => void; onDone?: (s: S) => void; resumeOnMount?: boolean } = {},
) {
  const [status, setStatus] = useState<S | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const cbs = useRef({ onTick, onDone });
  cbs.current = { onTick, onDone };

  const stop = useCallback(() => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  }, []);

  const poll = useCallback(() => {
    stop();
    let tick = 0;
    const run = async () => {
      try {
        const st = await api<S>(statusPath);
        setStatus(st);
        tick++;
        if (st.isRunning) cbs.current.onTick?.(st, tick);
        else {
          stop();
          cbs.current.onDone?.(st);
        }
      } catch {
        stop();
        setStatus((s) => (s ? { ...s, isRunning: false } : s));
      }
    };
    run();
    timer.current = setInterval(run, 1500);
  }, [statusPath, stop]);

  useEffect(() => {
    if (!resumeOnMount) return stop;
    api<S>(statusPath)
      .then((st) => {
        setStatus(st);
        if (st?.isRunning) poll();
      })
      .catch(() => {});
    return stop;
  }, [statusPath, poll, stop, resumeOnMount]);

  return { status, running: !!status?.isRunning, poll, setStatus };
}

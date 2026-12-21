import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, Maximize, Pause, Play, Search, X } from 'lucide-react';
import { createPortal } from 'react-dom';
import { Button, Empty, Loading, Segmented, StatusBadge } from '@/components/ui/primitives';
import { TimeSyncBadge } from '@/components/camera/badges';
import { useToast } from '@/components/ui/feedback';
import { api, liveFrameUrl, liveStreamUrl } from '@/lib/api';
import { useDvrs } from '@/lib/queries';
import { cn } from '@/lib/format';
import type { Camera, Dvr } from '@/lib/types';
import { MseVideo } from './MseVideo';

type Mode = 'snapshot' | 'stream';
type CamFilter = 'all' | 'online' | 'offline';

interface LiveInfo {
  dvr: Dvr;
  cameras: Camera[];
}

const COLS: Record<string, string> = {
  '1': 'grid-cols-1',
  '2': 'grid-cols-1 sm:grid-cols-2',
  '3': 'grid-cols-2 lg:grid-cols-3',
  '4': 'grid-cols-2 lg:grid-cols-4',
  '6': 'grid-cols-3 lg:grid-cols-6',
};

export function LivePage() {
  const toast = useToast();
  const { data: dvrs = [], isLoading: loadingDvrs } = useDvrs();
  const rootRef = useRef<HTMLDivElement>(null);

  const [search, setSearch] = useState('');
  const [region, setRegion] = useState('');
  const [dvrStatus, setDvrStatus] = useState('');
  const [dvrId, setDvrId] = useState<number | null>(null);
  const [cols, setCols] = useState('4');
  const [mode, setMode] = useState<Mode>('snapshot');
  const [interval, setIntervalMs] = useState(2000);
  const [camFilter, setCamFilter] = useState<CamFilter>('all');
  const [paused, setPaused] = useState(false);
  const [tick, setTick] = useState(0);
  const [lastAt, setLastAt] = useState('');
  const [lightbox, setLightbox] = useState<Camera | null>(null);

  const regions = useMemo(() => {
    const m = new Map<string, string>();
    dvrs.forEach((d) => d.region_name && m.set(String(d.region_id ?? d.region_name), d.region_name));
    return [...m.entries()];
  }, [dvrs]);

  const options = useMemo(() => {
    const q = search.trim().toLowerCase();
    return dvrs.filter((d) => {
      if (dvrStatus && d.status !== dvrStatus) return false;
      if (region && String(d.region_id) !== region && d.region_name !== region) return false;
      if (q && !`${d.name} ${d.ip_address} ${d.location || ''} ${d.location_name || ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [dvrs, search, region, dvrStatus]);

  // Pertahankan DVR aktif jika masih ada di hasil filter, kalau tidak pilih yang pertama
  useEffect(() => {
    if (!options.length) return;
    if (!options.some((d) => d.id === dvrId)) setDvrId(options[0].id);
  }, [options, dvrId]);

  const { data: info, isLoading, error } = useQuery({
    queryKey: ['live-info', dvrId],
    queryFn: () => api<LiveInfo>(`/api/dvr/${dvrId}/live-info`),
    enabled: !!dvrId,
  });

  // Satu timer untuk semua tile mode snapshot
  useEffect(() => {
    if (mode !== 'snapshot' || paused || !info) return;
    const t = setInterval(() => {
      setTick((x) => x + 1);
      setLastAt(new Date().toLocaleTimeString('id-ID'));
    }, interval);
    return () => clearInterval(t);
  }, [mode, paused, interval, info]);

  const cams = useMemo(
    () => (info?.cameras || []).filter((c) => (camFilter === 'online' ? c.status === 'online' : camFilter === 'offline' ? c.status !== 'online' : true)),
    [info, camFilter],
  );

  const togglePause = () => {
    setPaused((p) => !p);
    toast(paused ? 'Live view dilanjutkan' : 'Live view dijeda');
  };

  const fullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else rootRef.current?.requestFullscreen().catch(() => {});
  };

  const active = !paused;
  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col bg-bg">
      {/* Kontrol */}
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface px-4 py-2.5 lg:px-6">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" />
          <input className="field w-40! pl-8!" placeholder="Cari nama / IP…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <select className="field w-auto!" value={region} onChange={(e) => setRegion(e.target.value)}>
          <option value="">Semua wilayah</option>
          {regions.map(([v, n]) => (
            <option key={v} value={v}>
              {n}
            </option>
          ))}
        </select>
        <select className="field w-auto!" value={dvrStatus} onChange={(e) => setDvrStatus(e.target.value)}>
          <option value="">Semua status</option>
          <option value="online">Online</option>
          <option value="offline">Offline</option>
        </select>
        <select className="field w-auto! max-w-80 min-w-55 font-medium" value={dvrId ?? ''} onChange={(e) => setDvrId(parseInt(e.target.value) || null)}>
          {!options.length && <option value="">(Tidak ada DVR yang cocok)</option>}
          {options.map((d) => (
            <option key={d.id} value={d.id}>
              {d.status === 'online' ? '● ' : '○ '}
              {d.name} — {d.ip_address}
            </option>
          ))}
        </select>

        <div className="mx-1 hidden h-6 w-px bg-line xl:block" />

        <Segmented size="xs" value={mode} onChange={setMode} options={[{ value: 'snapshot', label: 'Snapshot' }, { value: 'stream', label: 'Stream' }]} />
        <Segmented
          size="xs"
          value={cols}
          onChange={setCols}
          options={['1', '2', '3', '4', '6'].map((c) => ({ value: c, label: <span className="font-mono">{c}×</span> }))}
        />
        {mode === 'snapshot' && (
          <select className="field h-[30px]! w-auto! py-0! text-[12px]!" value={interval} onChange={(e) => setIntervalMs(parseInt(e.target.value))} title="Interval refresh">
            {[1500, 2000, 3000, 5000, 10000].map((ms) => (
              <option key={ms} value={ms}>
                {ms / 1000} detik
              </option>
            ))}
          </select>
        )}
        <Segmented size="xs" value={camFilter} onChange={setCamFilter} options={[{ value: 'all', label: 'Semua' }, { value: 'online', label: 'Online' }, { value: 'offline', label: 'Offline' }]} />

        <div className="ml-auto flex items-center gap-2">
          <span className="flex items-center gap-2 font-mono text-[11px] text-muted">
            <span className={cn('led', active ? 'led-bad led-pulse' : 'led-idle')} />
            {mode === 'stream' ? (active ? 'LIVE' : 'DIJEDA') : lastAt || '–'}
          </span>
          <Button size="sm" variant={paused ? 'primary' : 'secondary'} icon={paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />} onClick={togglePause}>
            {paused ? 'Lanjutkan' : 'Jeda'}
          </Button>
          <Button size="sm" icon={<Maximize className="size-3.5" />} onClick={fullscreen}>
            Layar penuh
          </Button>
        </div>
      </div>

      {/* Info DVR */}
      {info && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-2 text-[12.5px] lg:px-6">
          <StatusBadge status={info.dvr.status} />
          <b className="font-semibold">{info.dvr.name}</b>
          <span className="font-mono text-[12px] text-muted">
            {info.dvr.ip_address}:{info.dvr.port}
          </span>
          {info.dvr.location && <span className="text-muted">· {info.dvr.location}</span>}
          <span className="ml-auto">
            <TimeSyncBadge diff={info.dvr.time_diff_seconds} deviceTime={info.dvr.device_time} />
          </span>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto p-3 lg:p-4">
        {loadingDvrs || isLoading ? (
          <Loading label="Memuat kamera…" />
        ) : error ? (
          <Empty tone="bad">Gagal memuat kamera: {(error as Error).message}</Empty>
        ) : !cams.length ? (
          <Empty>Tidak ada kamera yang sesuai filter.</Empty>
        ) : (
          <div className={cn('grid gap-2', COLS[cols])}>
            {cams.map((c) => (
              <LiveTile key={`${dvrId}-${c.channel_no}-${mode}`} dvrId={dvrId!} cam={c} mode={mode} active={active} tick={tick} onOpen={() => setLightbox(c)} />
            ))}
          </div>
        )}
      </div>

      {lightbox && dvrId && (
        <LiveLightbox key={`${dvrId}-${lightbox.channel_no}-${mode}`} dvrId={dvrId} cam={lightbox} mode={mode} active={active} tick={tick} onClose={() => setLightbox(null)} container={rootRef.current} />
      )}
    </div>
  );
}

/** Tile kamera live. Mode snapshot: frame baru tiap `tick` (dilewati jika frame sebelumnya belum selesai). */
const LiveTile = memo(function LiveTile({ dvrId, cam, mode, active, tick, onOpen }: { dvrId: number; cam: Camera; mode: Mode; active: boolean; tick: number; onOpen: () => void }) {
  const online = cam.status === 'online';
  const mse = useMse(mode, active, online);
  const { imgRef, src, onLoad, onError, loaded } = useLiveSrc(dvrId, cam.channel_no, mode, active && !mse.on, tick, online);
  return (
    <button type="button" onClick={onOpen} className="group overflow-hidden rounded-lg border border-line bg-surface text-left transition-colors hover:border-line-strong">
      <div className="viewfinder feed-noise relative aspect-video">
        {mse.on ? (
          <MseVideo dvrId={dvrId} ch={cam.channel_no} onFail={mse.fail} className="absolute inset-0 size-full object-cover" />
        ) : (
          <img
            ref={imgRef}
            src={src || undefined}
            alt=""
            onLoad={onLoad}
            onError={onError}
            className={cn('absolute inset-0 size-full object-cover transition-opacity', src && loaded ? 'opacity-100' : 'opacity-0')}
          />
        )}
        <span className="absolute top-2 left-2 z-2 rounded bg-black/60 px-1.5 py-px font-mono text-[10.5px] tracking-wider text-white/90">CH {String(cam.channel_no).padStart(2, '0')}</span>
        {mode === 'stream' && online && active && (
          <span className="absolute top-2 right-2 z-2 flex items-center gap-1 rounded bg-bad px-1.5 py-px font-mono text-[9.5px] font-semibold tracking-wider text-white">
            <span className="led-pulse size-1.5 rounded-full bg-white" /> LIVE
          </span>
        )}
        {!online && <span className="absolute inset-0 z-1 grid place-items-center font-mono text-[11px] tracking-widest text-white/40">NO SIGNAL</span>}
      </div>
      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5">
        <span className="truncate text-[12px] font-medium" title={cam.name}>
          {cam.name}
        </span>
        <span className={cn('led size-1.5!', online ? 'led-ok' : 'led-bad')} />
      </div>
    </button>
  );
});

/**
 * Mode stream memakai go2rtc (MSE, video H.264 hemat bandwidth) bila server mengaktifkan GO2RTC_URL.
 * Gagal sekali → kamera ini kembali ke MJPEG sampai halaman dimuat ulang.
 */
function useMse(mode: Mode, active: boolean, online: boolean) {
  const { data } = useQuery({
    queryKey: ['live', 'config'],
    queryFn: () => api<{ go2rtc: boolean }>('/api/live/config'),
    staleTime: Infinity,
  });
  const [failed, setFailed] = useState(false);
  const fail = useCallback((reason: string) => {
    console.warn(`[Live] go2rtc gagal (${reason}), pakai MJPEG`);
    setFailed(true);
  }, []);
  return { on: !!data?.go2rtc && mode === 'stream' && active && online && !failed, fail };
}

/**
 * Mengelola src <img> live. Memutus koneksi dengan mengosongkan img.src secara langsung
 * (melepas elemen dari DOM saja tidak selalu menghentikan stream MJPEG → FFmpeg server
 * tetap jalan). `tick` hanya bertambah di mode snapshot.
 */
function useLiveSrc(dvrId: number, ch: number, mode: Mode, active: boolean, tick: number, online: boolean) {
  const imgRef = useRef<HTMLImageElement>(null);
  const [src, setSrc] = useState('');
  const [loaded, setLoaded] = useState(false);
  const pending = useRef(false);
  const fellBack = useRef(false);

  const cut = () => {
    if (imgRef.current) imgRef.current.src = '';
    pending.current = false;
    setSrc('');
  };

  useEffect(() => {
    if (!active) {
      if (mode === 'stream') cut();
      return;
    }
    if (mode === 'stream' && online && !fellBack.current) {
      setSrc(liveStreamUrl(dvrId, ch));
      return;
    }
    if (pending.current) return; // frame sebelumnya belum selesai → lewati tick ini
    pending.current = true;
    setSrc(liveFrameUrl(dvrId, ch));
  }, [dvrId, ch, mode, active, online, tick]); // eslint-disable-line react-hooks/exhaustive-deps

  // Putuskan koneksi saat tile dilepas (ganti DVR / ganti mode / pindah halaman)
  useEffect(
    () => () => {
      if (imgRef.current) imgRef.current.src = '';
    },
    [],
  );

  return {
    imgRef,
    src,
    loaded,
    onLoad: () => {
      pending.current = false;
      setLoaded(true);
    },
    onError: () => {
      pending.current = false;
      // Stream RTSP gagal → turun ke snapshot
      if (mode === 'stream' && !fellBack.current) {
        fellBack.current = true;
        setSrc(liveFrameUrl(dvrId, ch));
      } else setLoaded(false);
    },
  };
}

function LiveLightbox({ dvrId, cam, mode, active, tick, onClose, container }: { dvrId: number; cam: Camera; mode: Mode; active: boolean; tick: number; onClose: () => void; container: HTMLElement | null }) {
  const mse = useMse(mode, active, cam.status === 'online');
  const { imgRef, src, onLoad, onError } = useLiveSrc(dvrId, cam.channel_no, mode, active && !mse.on, tick, cam.status === 'online');
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [onClose]);

  // Portal ke container live (bukan body) supaya tetap tampil saat mode layar penuh
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="animate-pop flex w-full max-w-300 flex-col overflow-hidden rounded-xl bg-surface shadow-pop">
        <div className="flex items-center gap-3 border-b border-line px-4 py-2.5">
          <span className={cn('led', active ? 'led-bad led-pulse' : 'led-idle')} />
          <span className="font-semibold">{cam.name}</span>
          <span className="font-mono text-[12px] text-muted">CH {cam.channel_no}</span>
          <span className="ml-auto font-mono text-[11px] text-muted">{mode === 'stream' ? 'LIVE STREAM' : active ? `frame ${new Date().toLocaleTimeString('id-ID')}` : 'dijeda'}</span>
          <Button size="xs" variant="ghost" icon={<ExternalLink className="size-3" />} onClick={() => window.open(liveFrameUrl(dvrId, cam.channel_no), '_blank')}>
            Tab baru
          </Button>
          <button onClick={onClose} className="grid size-7 cursor-pointer place-items-center rounded-md text-muted hover:bg-surface-2 hover:text-ink" aria-label="Tutup">
            <X className="size-4" />
          </button>
        </div>
        <div className="viewfinder feed-noise relative aspect-video">
          {mse.on ? (
            <MseVideo dvrId={dvrId} ch={cam.channel_no} onFail={mse.fail} className="absolute inset-0 size-full object-contain" />
          ) : (
            <img ref={imgRef} src={src || undefined} alt="" onLoad={onLoad} onError={onError} className={cn('absolute inset-0 size-full object-contain', !src && 'opacity-0')} />
          )}
        </div>
      </div>
    </div>,
    container || document.body,
  );
}

import { memo, useEffect, useRef, useState } from 'react';
import { CalendarDays, Camera as CameraIcon, Loader2, Maximize2, Pencil, RefreshCw, Server } from 'lucide-react';
import { authUrl, thumbnailUrl } from '@/lib/api';
import { cn, formatShortDate } from '@/lib/format';
import { useToast } from '@/components/ui/feedback';
import { camKey, queueAutoSnapshot, refreshSnapshot, useCamOverride } from './cameraStore';
import { TimeSyncBadge } from './badges';
import { useCameraDialogs } from './CameraDialogs';

export interface CamInfo {
  dvrId: number;
  channelNo: number;
  name: string;
  online: boolean;
  lastAt?: string | null;
  thumbnailPath?: string | null;
  dvrName: string;
  location?: string | null;
  dvrIp?: string;
  timeDiff?: number | null;
  deviceTime?: string | null;
  installed?: boolean;
  recStart?: string | null;
  recEnd?: string | null;
  recDays?: number | null;
  recCheckedAt?: string | null;
}

/** Rentang rekaman kamera di HDD DVR (hasil "Cek rekaman"). */
function CamRecording({ cam }: { cam: CamInfo }) {
  if (cam.recStart) {
    const start = formatShortDate(cam.recStart);
    const end = formatShortDate(cam.recEnd);
    return (
      <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted" title={`Rekaman tersedia dari ${start} s/d ${end}`}>
        <CalendarDays className="size-3 shrink-0" />
        <span className="truncate tabular-nums">
          {start} → {end}
        </span>
        {!!cam.recDays && <span className="shrink-0 font-mono text-accent tabular-nums">{cam.recDays} hr</span>}
      </div>
    );
  }
  if (cam.recCheckedAt)
    return (
      <div className="flex items-center gap-1.5 text-[11px] text-warn" title={`Dicek ${cam.recCheckedAt}`}>
        <CalendarDays className="size-3 shrink-0" /> Tidak ada rekaman
      </div>
    );
  return null;
}

/* Satu IntersectionObserver bersama untuk ratusan kartu kamera (lebih ringan dari 1 observer per kartu). */
const visCallbacks = new WeakMap<Element, () => void>();
let sharedIO: IntersectionObserver | null = null;
function observeOnce(el: Element, cb: () => void) {
  sharedIO ??= new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        visCallbacks.get(e.target)?.();
        visCallbacks.delete(e.target);
        sharedIO!.unobserve(e.target);
      }
    },
    { rootMargin: '160px 0px', threshold: 0.05 },
  );
  visCallbacks.set(el, cb);
  sharedIO.observe(el);
  return () => {
    visCallbacks.delete(el);
    sharedIO?.unobserve(el);
  };
}

/** <img> snapshot kamera: baru dimuat saat terlihat, auto-ambil snapshot kalau belum ada. */
export function CamFrame({ cam, className, eager }: { cam: CamInfo; className?: string; eager?: boolean }) {
  const key = camKey(cam.dvrId, cam.channelNo);
  const ov = useCamOverride(key);
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(!!eager);
  const [failedAt, setFailedAt] = useState(0);
  const [loadedSrc, setLoadedSrc] = useState('');

  useEffect(() => {
    if (visible || !ref.current) return;
    return observeOnce(ref.current, () => setVisible(true));
  }, [visible]);

  useEffect(() => {
    if (visible && cam.online && !cam.lastAt && !ov?.src) queueAutoSnapshot(cam.dvrId, cam.channelNo);
  }, [visible, cam.online, cam.lastAt, cam.dvrId, cam.channelNo, ov?.src]);

  let src: string | undefined;
  if (visible) {
    if (ov?.src) src = authUrl(ov.src);
    // Waktunya disimpan sekali saat gagal. Date.now() di sini mengganti src tiap render, jadi foto diminta tanpa henti.
    else if (failedAt || !cam.thumbnailPath) src = thumbnailUrl(cam.dvrId, cam.channelNo, failedAt || undefined);
    else src = authUrl(cam.thumbnailPath, { t: cam.lastAt || '' });
  }
  // Bukan direset lewat useEffect: foto dari cache selesai dimuat sebelum effect jalan, lalu tersembunyi terus.
  const loaded = !!src && loadedSrc === src;

  return (
    <div ref={ref} className={cn('viewfinder feed-noise aspect-video w-full', className)}>
      {src && (
        <img
          key={src}
          src={src}
          alt={cam.name}
          decoding="async"
          loading="lazy"
          onLoad={() => setLoadedSrc(src)}
          onError={() => !failedAt && !ov?.src && setFailedAt(Date.now())}
          className={cn('absolute inset-0 size-full object-cover transition-opacity duration-300', loaded ? 'opacity-100' : 'opacity-0', !cam.online && 'grayscale-[0.6]')}
        />
      )}
      {!loaded && (
        <div className="absolute inset-0 grid place-items-center text-white/25">
          <CameraIcon className="size-6" strokeWidth={1.4} />
        </div>
      )}
      {ov?.loading && (
        <div className="absolute inset-0 z-3 grid place-items-center bg-black/45 text-white/80">
          <Loader2 className="size-5 animate-spin" />
        </div>
      )}
    </div>
  );
}

export const CameraCard = memo(function CameraCard({ cam, showDvr }: { cam: CamInfo; showDvr?: boolean }) {
  const key = camKey(cam.dvrId, cam.channelNo);
  const ov = useCamOverride(key);
  const toast = useToast();
  const { openPreview, openEdit, canEdit } = useCameraDialogs();
  const name = ov?.name ?? cam.name;
  const at = ov?.at ?? cam.lastAt;

  const snap = async () => {
    try {
      await refreshSnapshot(cam.dvrId, cam.channelNo);
      toast(`Snapshot CH ${cam.channelNo} diperbarui`, 'success');
    } catch (e) {
      toast(`Gagal: ${(e as Error).message}`, 'error');
    }
  };

  return (
    <article className="group flex flex-col overflow-hidden rounded-lg border border-line bg-surface transition-colors hover:border-line-strong">
      <button type="button" className="relative block cursor-zoom-in text-left" onClick={() => openPreview({ ...cam, name })}>
        <CamFrame cam={cam} />
        <span className="absolute top-2 left-2 z-2 rounded bg-black/60 px-1.5 py-px font-mono text-[10.5px] font-medium tracking-wider text-white/90 backdrop-blur-sm">
          CH {String(cam.channelNo).padStart(2, '0')}
        </span>
        <span className="absolute top-2 right-2 z-2 flex items-center gap-1.5 rounded bg-black/60 px-1.5 py-px text-[10.5px] font-medium text-white/90 backdrop-blur-sm">
          <span className={cn('led size-1.5!', cam.online ? 'led-ok' : 'led-bad')} />
          {cam.online ? 'LIVE' : 'OFF'}
        </span>
        <span className="absolute inset-x-0 bottom-0 z-2 bg-linear-to-t from-black/75 to-transparent px-2 pt-5 pb-1.5 font-mono text-[10px] text-white/75 tabular-nums">
          {ov?.loading ? 'memuat snapshot…' : at ? at : cam.online ? 'belum ada snapshot' : 'kamera offline'}
        </span>
      </button>

      <div className="flex flex-1 flex-col gap-1 px-3 pt-2.5 pb-2">
        <div className="truncate text-[13px] font-medium" title={name}>
          {name}
        </div>
        {showDvr && (
          <div className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-ink-2">
            <Server className="size-3 shrink-0 text-muted" />
            <span className="truncate">{cam.dvrName}</span>
            {cam.dvrIp && <span className="shrink-0 font-mono text-[10.5px] text-muted">{cam.dvrIp}</span>}
          </div>
        )}
        <CamRecording cam={cam} />
        <div className="mt-auto flex items-center justify-between gap-2 pt-1">
          {showDvr ? (
            <TimeSyncBadge diff={cam.timeDiff} compact />
          ) : (
            <span className="text-[11px] text-muted">{cam.installed === false ? 'Slot kosong' : 'Terpasang'}</span>
          )}
          <div className="flex items-center gap-0.5 opacity-70 transition-opacity group-hover:opacity-100">
            <IconBtn title="Perbesar" onClick={() => openPreview({ ...cam, name })}>
              <Maximize2 />
            </IconBtn>
            <IconBtn title="Ambil snapshot langsung dari DVR" onClick={snap} disabled={ov?.loading}>
              <RefreshCw className={cn(ov?.loading && 'animate-spin')} />
            </IconBtn>
            {canEdit && (
              <IconBtn title="Edit nama kamera" onClick={() => openEdit({ ...cam, name })}>
                <Pencil />
              </IconBtn>
            )}
          </div>
        </div>
      </div>
    </article>
  );
});

function IconBtn({ children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...rest}
      className="grid size-7 cursor-pointer place-items-center rounded-md text-muted hover:bg-surface-2 hover:text-ink disabled:opacity-40 [&>svg]:size-3.5"
    >
      {children}
    </button>
  );
}

export function CameraGrid({ children }: { children: React.ReactNode }) {
  return <div className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-3">{children}</div>;
}

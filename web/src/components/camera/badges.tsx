import { CalendarDays, Clock, RefreshCw } from 'lucide-react';
import { Badge } from '@/components/ui/primitives';
import { cn, formatOffset, formatShortDate, formatWitaClock } from '@/lib/format';
import type { Disk, Dvr } from '@/lib/types';

/** Selisih jam DVR vs server. ≤15 dtk sinkron, ≤2 menit kuning, selebihnya merah. */
export function TimeSyncBadge({
  diff,
  deviceTime,
  onSync,
  compact,
}: {
  diff?: number | null;
  deviceTime?: string | null;
  onSync?: () => void;
  compact?: boolean;
}) {
  if (diff === null || diff === undefined)
    return (
      <Badge title="Belum pernah dicek waktu sinkronisasinya">
        <Clock className="size-3" />–
      </Badge>
    );
  const abs = Math.abs(diff);
  const off = formatOffset(diff);
  const tone = abs <= 15 ? 'ok' : abs <= 120 ? 'warn' : 'bad';
  const badge = (
    <Badge tone={tone} title={`Selisih jam DVR terhadap server: ${off}`}>
      <Clock className="size-3" />
      <span className="font-mono tabular-nums">{abs <= 15 ? `Sinkron ${off}` : off}</span>
    </Badge>
  );
  if (compact) return badge;
  const clock = formatWitaClock(deviceTime);
  return (
    <div className="inline-flex flex-col gap-1">
      <div className="flex items-center gap-1">
        {badge}
        {onSync && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onSync();
            }}
            title="Sinkronkan jam DVR dengan server sekarang"
            className="grid size-5 cursor-pointer place-items-center rounded text-muted hover:bg-surface-3 hover:text-accent"
          >
            <RefreshCw className="size-3" />
          </button>
        )}
      </div>
      {clock && <span className="font-mono text-[10.5px] text-muted tabular-nums">{clock}</span>}
    </div>
  );
}

export function RecordingBadge({ dvr, onCheck }: { dvr: Dvr; onCheck?: () => void }) {
  const canCheck = dvr.status === 'online' && onCheck;
  const btn = canCheck ? (
    <button
      onClick={(e) => {
        e.stopPropagation();
        onCheck!();
      }}
      title="Cek rentang tanggal rekaman di HDD DVR ini"
      className="grid size-5 cursor-pointer place-items-center rounded text-muted hover:bg-surface-3 hover:text-accent"
    >
      <CalendarDays className="size-3" />
    </button>
  ) : null;

  if (dvr.recording_start_at) {
    const start = formatShortDate(dvr.recording_start_at);
    const end = dvr.recording_end_at ? formatShortDate(dvr.recording_end_at) : '-';
    return (
      <div className="inline-flex flex-col gap-1">
        <div className="flex items-center gap-1">
          <Badge tone="accent" title={`Rekaman tersedia dari ${start} s/d ${end}`}>
            {dvr.retention_days ? <span className="font-mono tabular-nums">{dvr.retention_days} hari</span> : 'Ada rekaman'}
          </Badge>
          {btn}
        </div>
        <span className="text-[10.5px] whitespace-nowrap text-muted">
          {start} → {end}
        </span>
      </div>
    );
  }
  if (dvr.retention_checked_at)
    return (
      <div className="flex items-center gap-1">
        <Badge tone="warn" title={`Dicek ${dvr.retention_checked_at}, tidak ditemukan rekaman`}>
          Kosong
        </Badge>
        {btn}
      </div>
    );
  return canCheck ? (
    <button onClick={(e) => (e.stopPropagation(), onCheck!())} className="cursor-pointer text-[11.5px] text-accent hover:underline">
      Cek rekaman
    </button>
  ) : (
    <span className="text-muted">–</span>
  );
}

export function HddBars({ disks }: { disks: Disk[] }) {
  if (!disks.length) return <span className="text-muted">–</span>;
  return (
    <div className="flex flex-col gap-1.5">
      {disks.map((d) => {
        const ok = d.status === 'ok';
        const used = d.capacity_mb ? Math.round(((d.capacity_mb - d.free_space_mb) / d.capacity_mb) * 100) : 0;
        const gb = d.capacity_mb ? (d.capacity_mb / 1024).toFixed(0) : '?';
        return (
          <div key={d.hdd_no} className="flex items-center gap-2" title={`HDD${d.hdd_no} · ${d.status} · ${gb} GB`}>
            <span className="w-8 font-mono text-[10px] text-muted">HDD{d.hdd_no}</span>
            <div className="h-1.5 w-10 overflow-hidden rounded-full bg-surface-3">
              <div className={cn('h-full rounded-full', !ok ? 'bg-bad' : used > 90 ? 'bg-warn' : 'bg-ok')} style={{ width: `${ok ? used : 100}%` }} />
            </div>
            <span className={cn('font-mono text-[10.5px] whitespace-nowrap tabular-nums', ok ? 'text-ink-2' : 'text-bad')}>
              {ok ? `${used}%` : (d.status || 'unknown').toUpperCase()}
              <span className="text-faint">/{gb}G</span>
            </span>
          </div>
        );
      })}
    </div>
  );
}

const PROTO: Record<string, [string, 'neutral' | 'accent' | 'warn']> = {
  isapi: ['ISAPI', 'neutral'],
  onvif: ['ONVIF', 'accent'],
  psia: ['PSIA', 'warn'],
};
export function ProtocolBadge({ protocol }: { protocol?: string | null }) {
  const [label, tone] = PROTO[protocol || ''] || ['Auto', 'warn'];
  return (
    <Badge tone={tone} className="font-mono !text-[10.5px] tracking-wide">
      {label}
    </Badge>
  );
}

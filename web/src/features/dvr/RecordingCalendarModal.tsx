import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, Check, ChevronLeft, ChevronRight, Loader2, RefreshCw, TriangleAlert } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { Button, Callout, Empty, Loading } from '@/components/ui/primitives';
import { api } from '@/lib/api';
import { qk } from '@/lib/queries';
import { cn, formatShortDate } from '@/lib/format';
import type { Dvr, RecordingCalendar, RecordingCalendarCamera } from '@/lib/types';

// Minggu ditulis merah seperti kalender dinding Indonesia.
const WEEKDAY = ['M', 'S', 'S', 'R', 'K', 'J', 'S'];

type RangeResult = {
  recording_start_at: string | null;
  recording_end_at: string | null;
  retention_days: number;
  cameras_total: number;
  cameras_with_recording: number;
  cameras_failed: number;
  cameras: Array<{ channel_no: number; recording_start_at?: string | null; recording_end_at?: string | null; retention_days?: number; error?: string }>;
};

const monthKey = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}`;

/** Daftar kamera DVR + kalender bulanan per kamera: tanggal yang punya rekaman diberi centang. */
export function RecordingCalendarModal({ dvr, onClose, onRangeUpdated }: { dvr: Dvr; onClose: () => void; onRangeUpdated: () => void }) {
  const qc = useQueryClient();
  const today = new Date();
  const [cursor, setCursor] = useState({ y: today.getFullYear(), m: today.getMonth() + 1 });
  const month = monthKey(cursor.y, cursor.m);
  const isCurrentMonth = cursor.y === today.getFullYear() && cursor.m === today.getMonth() + 1;

  const cal = useQuery({
    queryKey: ['recording-calendar', dvr.id, month],
    queryFn: () => api<RecordingCalendar>(`/api/dvr/${dvr.id}/recording-calendar?month=${month}`),
    retry: false,
    staleTime: 5 * 60_000,
  });

  // Rentang rekaman (tanggal terawal s/d terakhir) diperbarui otomatis sekali, SETELAH kalender
  // pertama selesai dibaca, supaya DVR tidak menerima dua batch pencarian sekaligus.
  const [range, setRange] = useState<RangeResult | null>(null);
  const [rangeState, setRangeState] = useState<'idle' | 'running' | 'error'>('idle');
  const [rangeError, setRangeError] = useState('');
  const autoRan = useRef(false);

  const runRange = async () => {
    setRangeState('running');
    try {
      const r = await api<RangeResult>(`/api/dvr/${dvr.id}/check-recording`, { method: 'POST' });
      setRange(r);
      setRangeState('idle');
      qc.invalidateQueries({ queryKey: qk.cameras(dvr.id) });
      qc.invalidateQueries({ queryKey: qk.gallery });
      onRangeUpdated();
    } catch (e) {
      setRangeError((e as Error).message);
      setRangeState('error');
    }
  };

  useEffect(() => {
    if (autoRan.current || cal.isFetching) return;
    if (cal.isSuccess || cal.isError) {
      autoRan.current = true;
      runRange();
    }
    // runRange sengaja tidak masuk deps: cukup sekali per modal dibuka.
  }, [cal.isSuccess, cal.isError, cal.isFetching]);

  const shift = (delta: number) =>
    setCursor(({ y, m }) => {
      const d = new Date(y, m - 1 + delta, 1);
      return { y: d.getFullYear(), m: d.getMonth() + 1 };
    });

  const monthLabel = new Date(cursor.y, cursor.m - 1, 1).toLocaleDateString('id-ID', { month: 'long', year: 'numeric' });
  const rangeByCh = new Map(range?.cameras.filter((c) => !c.error).map((c) => [c.channel_no, c]));

  const dvrStart = range ? range.recording_start_at : dvr.recording_start_at;
  const dvrEnd = range ? range.recording_end_at : dvr.recording_end_at;
  const dvrDays = range ? range.retention_days : dvr.retention_days;

  return (
    <Modal
      open
      onClose={onClose}
      width="xl"
      icon={<CalendarDays className="size-4" />}
      title={`Rekaman per tanggal: ${dvr.name}`}
      footer={
        <>
          <Button icon={<RefreshCw className="size-3.5" />} loading={rangeState === 'running'} onClick={runRange}>
            Perbarui rentang
          </Button>
          <Button variant="primary" onClick={onClose}>
            Tutup
          </Button>
        </>
      }
    >
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <div className="text-[12px] text-muted">Rekaman tersimpan di HDD</div>
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-[22px] leading-tight font-medium tabular-nums">{dvrDays ? `${dvrDays} hari` : dvrStart ? 'Ada' : '–'}</span>
            {dvrStart && (
              <span className="text-[12px] text-ink-2">
                {formatShortDate(dvrStart)} s/d {formatShortDate(dvrEnd)}
              </span>
            )}
          </div>
          <RangeStatus state={rangeState} error={rangeError} result={range} />
        </div>

        <div className="flex items-center gap-1" role="group" aria-label="Pilih bulan">
          <button onClick={() => shift(-1)} className={navBtn} aria-label="Bulan sebelumnya">
            <ChevronLeft className="size-4" />
          </button>
          <span className="w-34 text-center text-[13px] font-semibold capitalize" aria-live="polite">
            {monthLabel}
          </span>
          <button onClick={() => shift(1)} disabled={isCurrentMonth} className={navBtn} aria-label="Bulan berikutnya">
            <ChevronRight className="size-4" />
          </button>
        </div>
      </div>

      <div className="mt-4">
        {cal.isLoading ? (
          <Loading label="Membaca kalender rekaman dari DVR…" />
        ) : cal.error ? (
          <Empty tone="bad" icon={<TriangleAlert className="size-5" />}>
            {(cal.error as Error).message}
          </Empty>
        ) : cal.data && cal.data.cameras.length === 0 ? (
          <Empty>Belum ada kamera yang ditandai terpasang di DVR ini.</Empty>
        ) : cal.data ? (
          <>
            {cal.data.source === 'search' && (
              <div className="mb-3">
                <Callout tone="info">DVR ini tidak punya kalender rekaman bawaan. Tanggal dihitung dari daftar potongan rekaman, jadi pembacaannya bisa sedikit lebih lama.</Callout>
              </div>
            )}
            <CalendarMatrix data={cal.data} year={cursor.y} month={cursor.m} today={isCurrentMonth ? today.getDate() : 0} rangeByCh={rangeByCh} refreshing={cal.isFetching} />
            <Legend />
          </>
        ) : null}
      </div>
    </Modal>
  );
}

const navBtn =
  'grid size-8 cursor-pointer place-items-center rounded-md border border-line text-ink-2 hover:border-line-strong hover:text-ink disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-accent';

function RangeStatus({ state, error, result }: { state: 'idle' | 'running' | 'error'; error: string; result: RangeResult | null }) {
  if (state === 'running')
    return (
      <div className="mt-1 flex items-center gap-1.5 text-[11.5px] text-muted">
        <Loader2 className="size-3 animate-spin" />
        Memperbarui rentang rekaman tiap kamera…
      </div>
    );
  if (state === 'error') return <div className="mt-1 text-[11.5px] text-bad">Rentang belum diperbarui: {error}</div>;
  if (result)
    return (
      <div className="mt-1 text-[11.5px] text-muted">
        {result.cameras_with_recording} dari {result.cameras_total} kamera punya rekaman
        {result.cameras_failed ? `, ${result.cameras_failed} gagal dicek` : ''}
      </div>
    );
  return null;
}

function CalendarMatrix({
  data,
  year,
  month,
  today,
  rangeByCh,
  refreshing,
}: {
  data: RecordingCalendar;
  year: number;
  month: number;
  today: number;
  rangeByCh: Map<number, RangeResult['cameras'][number]>;
  refreshing: boolean;
}) {
  const days = Array.from({ length: data.days_in_month }, (_, i) => i + 1);
  const weekday = (d: number) => new Date(year, month - 1, d).getDay();
  const dateLabel = (d: number) => new Date(year, month - 1, d).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long' });

  return (
    <div className={cn('overflow-x-auto rounded-lg border border-line transition-opacity', refreshing && 'opacity-60')}>
      <table className="w-full border-separate border-spacing-0 text-[12px]">
        <caption className="sr-only">Tanggal yang punya rekaman per kamera, {data.month}</caption>
        <thead>
          <tr>
            <th scope="col" className="sticky left-0 z-10 min-w-40 border-b border-line bg-surface-2 px-3 py-1.5 text-left text-[11.5px] font-medium text-muted">
              Kamera
            </th>
            {days.map((d) => {
              const wd = weekday(d);
              return (
                <th key={d} scope="col" title={dateLabel(d)} className={cn('border-b border-line bg-surface-2 px-px py-1 font-normal', d === today && 'bg-accent-soft')}>
                  <div className={cn('text-[9.5px] leading-3', wd === 0 ? 'text-bad' : 'text-faint')}>{WEEKDAY[wd]}</div>
                  <div className={cn('font-mono text-[11px] leading-4 tabular-nums', d === today ? 'font-semibold text-accent' : wd === 0 ? 'text-bad' : 'text-ink-2')}>{d}</div>
                </th>
              );
            })}
            <th scope="col" className="border-b border-line bg-surface-2 px-3 py-1.5 text-right text-[11.5px] font-medium whitespace-nowrap text-muted">
              Hari
            </th>
          </tr>
        </thead>
        <tbody>
          {data.cameras.map((cam) => (
            <CameraRow key={cam.channel_no} cam={cam} days={days} lastDay={data.last_checkable_day} today={today} range={rangeByCh.get(cam.channel_no)} dateLabel={dateLabel} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CameraRow({
  cam,
  days,
  lastDay,
  today,
  range,
  dateLabel,
}: {
  cam: RecordingCalendarCamera;
  days: number[];
  lastDay: number;
  today: number;
  range?: RangeResult['cameras'][number];
  dateLabel: (d: number) => string;
}) {
  const recorded = new Set(cam.days);
  const name = cam.name || `Kamera ${cam.channel_no}`;
  const start = range ? range.recording_start_at : cam.recording_start_at;
  const end = range ? range.recording_end_at : cam.recording_end_at;
  const retention = range ? range.retention_days : cam.retention_days;

  return (
    <tr className="group">
      <th scope="row" className="sticky left-0 z-10 max-w-56 border-b border-line bg-surface px-3 py-1.5 text-left font-normal group-last:border-b-0 group-hover:bg-surface-2">
        <div className="flex items-baseline gap-1.5">
          <span className="font-mono text-[10.5px] text-faint tabular-nums">CH{String(cam.channel_no).padStart(2, '0')}</span>
          <span className="truncate text-[12.5px] font-medium text-ink" title={name}>
            {name}
          </span>
        </div>
        <div className="truncate text-[10.5px] text-muted">
          {start ? `${formatShortDate(start)} s/d ${formatShortDate(end)}${retention ? `, ${retention} hari` : ''}` : 'Belum ada data rentang'}
        </div>
      </th>

      {cam.error ? (
        <td colSpan={days.length} className="border-b border-line px-3 text-[11.5px] text-bad group-last:border-b-0 group-hover:bg-surface-2">
          Kalender kamera ini gagal dibaca: {cam.error}
        </td>
      ) : (
        days.map((d) => {
          const checkable = d <= lastDay;
          const has = recorded.has(d);
          const label = `${name}, ${dateLabel(d)}: ${!checkable ? 'belum terjadi' : has ? 'ada rekaman' : 'tidak ada rekaman'}`;
          return (
            <td key={d} title={label} className={cn('border-b border-line px-px py-1 text-center group-last:border-b-0 group-hover:bg-surface-2', d === today && 'bg-accent-soft/60')}>
              <span
                className={cn(
                  'mx-auto grid size-5 place-items-center rounded-sm',
                  !checkable ? '' : has ? 'bg-ok-soft text-ok' : 'border border-dashed border-line-strong',
                )}
              >
                {checkable && has && <Check className="size-3.5" strokeWidth={3} aria-hidden />}
                <span className="sr-only">{label}</span>
              </span>
            </td>
          );
        })
      )}

      <td className="border-b border-line px-3 text-right font-mono text-[11.5px] whitespace-nowrap tabular-nums group-last:border-b-0 group-hover:bg-surface-2">
        {cam.error ? (
          <span className="text-faint">–</span>
        ) : (
          <>
            <span className={cn(cam.days.length === 0 ? 'text-bad' : cam.days.length < lastDay ? 'text-warn' : 'text-ok')}>{cam.days.length}</span>
            <span className="text-faint">/{lastDay}</span>
          </>
        )}
      </td>
    </tr>
  );
}

function Legend() {
  return (
    <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-muted">
      <span className="inline-flex items-center gap-1.5">
        <span className="grid size-4 place-items-center rounded-[3px] bg-ok-soft text-ok">
          <Check className="size-3" strokeWidth={3} />
        </span>
        Ada rekaman
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="size-4 rounded-[3px] border border-dashed border-line-strong" />
        Tidak ada rekaman
      </span>
      <span>Kolom angka di kanan: jumlah hari yang terekam bulan ini.</span>
    </div>
  );
}

import { useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Activity, ArrowDownToLine, ArrowUpFromLine, CameraOff, ChevronDown, HardDrive, Plug, RefreshCw, Zap } from 'lucide-react';
import { Page } from '@/components/layout/AppShell';
import { Badge, Button, Empty, Loading, Panel, Segmented } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/feedback';
import { NoteInput } from '@/components/NoteInput';
import { api } from '@/lib/api';
import { qk, useBackgroundJob, useBandwidth, useRefreshDvrData, useStats } from '@/lib/queries';
import { cn, formatBytes, formatMb, num, timeSince } from '@/lib/format';
import type { JobStatus, Stats } from '@/lib/types';

export function DashboardPage() {
  const { data: s, isLoading, dataUpdatedAt, refetch, isFetching } = useStats();
  if (isLoading || !s) return <Loading label="Memuat ringkasan…" />;

  return (
    <Page>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[12px] text-muted">
          <span className="led led-ok led-pulse !size-1.5" />
          Ping otomatis tiap 5 menit · tampilan diperbarui tiap menit · terakhir
          <span className="font-mono text-ink-2">{new Date(dataUpdatedAt).toLocaleTimeString('id-ID')}</span>
        </div>
        <Button size="xs" variant="ghost" icon={<RefreshCw className={cn('size-3', isFetching && 'animate-spin')} />} onClick={() => refetch()}>
          Muat ulang
        </Button>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <FleetCard
          label="Perangkat DVR"
          total={s.total}
          segments={[
            { n: s.online, tone: 'ok', label: 'Online' },
            { n: s.offline, tone: 'bad', label: 'Offline' },
            { n: Math.max(0, s.total - s.online - s.offline), tone: 'idle', label: 'Belum dicek' },
          ]}
        />
        <FleetCard
          label="Titik kamera terpasang"
          total={s.totalCameras}
          segments={[
            { n: s.onlineCameras, tone: 'ok', label: 'Online' },
            { n: s.offlineCamerasOnOnlineDVR, tone: 'warn', label: 'Loss di DVR online' },
            { n: s.offlineCamerasOnOfflineDVR, tone: 'bad', label: 'Ikut DVR offline' },
          ]}
        />
      </div>

      <BandwidthRow users={s.totalUsers} />

      <HddPanel s={s} />
      <OfflineDvrPanel s={s} />
      <OfflineCamPanel s={s} />

      <Panel title="Aktivitas terbaru" bodyClassName="max-h-[360px] overflow-y-auto">
        {!s.recentLogs.length ? (
          <Empty>Belum ada aktivitas</Empty>
        ) : (
          <ol className="relative px-5 py-3">
            <span className="absolute top-5 bottom-5 left-[25px] w-px bg-line" />
            {s.recentLogs.map((l) => (
              <li key={l.id} className="relative flex gap-3 py-1.5 pl-5">
                <span className="absolute top-[11px] left-[2px] size-[7px] rounded-full border-2 border-accent bg-surface" />
                <div className="min-w-0 flex-1 text-[12.5px]">
                  <span className="font-medium">{l.username || 'System'}</span> <span className="text-ink-2">— {l.detail || l.action}</span>
                </div>
                <span className="shrink-0 font-mono text-[11px] text-muted">{l.created_at}</span>
              </li>
            ))}
          </ol>
        )}
      </Panel>
    </Page>
  );
}

/* ---------------- Fleet health ---------------- */
type SegTone = 'ok' | 'bad' | 'warn' | 'idle';
const segBg: Record<SegTone, string> = { ok: 'bg-ok', bad: 'bg-bad', warn: 'bg-warn', idle: 'bg-faint/50' };
const segText: Record<SegTone, string> = { ok: 'text-ok', bad: 'text-bad', warn: 'text-warn', idle: 'text-muted' };

function FleetCard({ label, total, segments }: { label: string; total: number; segments: Array<{ n: number; tone: SegTone; label: string }> }) {
  const online = segments[0].n;
  const pct = total ? Math.round((online / total) * 1000) / 10 : 0;
  return (
    <section className="animate-rise relative overflow-hidden rounded-xl border border-line bg-surface p-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="eyebrow">{label}</div>
          <div className="mt-2 flex items-baseline gap-2 font-mono tabular-nums">
            <span className="text-[40px] leading-none font-medium tracking-tight text-ink">{num(online)}</span>
            <span className="text-[18px] text-faint">/ {num(total)}</span>
          </div>
          <div className="mt-1 text-[12px] text-muted">online saat ini</div>
        </div>
        <div className="text-right">
          <div className={cn('font-mono text-[22px] font-medium tabular-nums', pct >= 95 ? 'text-ok' : pct >= 80 ? 'text-warn' : 'text-bad')}>{pct}%</div>
          <div className="eyebrow mt-0.5 !text-[9.5px]">ketersediaan</div>
        </div>
      </div>
      <div className="mt-4 flex h-2 gap-[2px] overflow-hidden rounded-full bg-surface-3">
        {segments.map((sg) =>
          sg.n > 0 ? <div key={sg.label} className={cn('h-full first:rounded-l-full last:rounded-r-full', segBg[sg.tone])} style={{ flexGrow: sg.n }} title={`${sg.label}: ${sg.n}`} /> : null,
        )}
      </div>
      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5">
        {segments.map((sg) => (
          <div key={sg.label} className="flex items-center gap-2 text-[12px]">
            <span className={cn('size-2 rounded-sm', segBg[sg.tone])} />
            <span className="text-muted">{sg.label}</span>
            <span className={cn('font-mono font-medium tabular-nums', segText[sg.tone])}>{num(sg.n)}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

/* ---------------- Bandwidth ---------------- */
function BandwidthRow({ users }: { users: number }) {
  const { data } = useBandwidth();
  const [open, setOpen] = useState(false);
  const t = data?.today;
  const history = data?.history || [];
  const max = Math.max(1, ...history.map((h) => h.total_bytes));

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile icon={<ArrowDownToLine />} label="Bandwidth masuk" value={formatBytes(t?.bytes_in)} sub="Hari ini · WITA" />
        <Tile icon={<ArrowUpFromLine />} label="Bandwidth keluar" value={formatBytes(t?.bytes_out)} sub="Ke browser client" />
        <Tile
          icon={<Activity />}
          label="Total hari ini"
          value={formatBytes(t?.total_bytes)}
          sub={`${num(t?.requests_count)} request`}
          action={
            <button onClick={() => setOpen((o) => !o)} className="flex cursor-pointer items-center gap-1 text-[11px] text-accent hover:underline">
              7 hari <ChevronDown className={cn('size-3 transition-transform', open && 'rotate-180')} />
            </button>
          }
        />
        <Tile label="User aktif" value={num(users)} sub="Akun dashboard" />
      </div>
      {open && (
        <Panel title="Riwayat bandwidth per hari (WITA)">
          {!history.length ? (
            <Empty>Belum ada data traffic.</Empty>
          ) : (
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Tanggal</th>
                    <th>Masuk</th>
                    <th>Keluar</th>
                    <th className="w-[40%]">Total</th>
                    <th>Request</th>
                  </tr>
                </thead>
                <tbody className="font-mono text-[12px] tabular-nums">
                  {history.map((r) => (
                    <tr key={r.day}>
                      <td className="text-ink">{r.day}</td>
                      <td>{formatBytes(r.bytes_in)}</td>
                      <td>{formatBytes(r.bytes_out)}</td>
                      <td>
                        <div className="flex items-center gap-3">
                          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-3">
                            <div className="h-full rounded-full bg-accent" style={{ width: `${(r.total_bytes / max) * 100}%` }} />
                          </div>
                          <span className="w-20 text-right text-ink">{formatBytes(r.total_bytes)}</span>
                        </div>
                      </td>
                      <td>{num(r.requests_count)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}
    </div>
  );
}

function Tile({ icon, label, value, sub, action }: { icon?: ReactNode; label: string; value: ReactNode; sub?: ReactNode; action?: ReactNode }) {
  return (
    <div className="animate-rise rounded-xl border border-line bg-surface px-4 py-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="eyebrow flex items-center gap-1.5 [&>svg]:size-3">
          {icon}
          {label}
        </div>
        {action}
      </div>
      <div className="mt-1.5 font-mono text-[21px] font-medium tracking-tight tabular-nums">{value}</div>
      {sub && <div className="mt-0.5 text-[11.5px] text-muted">{sub}</div>}
    </div>
  );
}

/* ---------------- HDD bermasalah ---------------- */
const HDD_LABEL: Record<string, [string, 'bad' | 'warn' | 'accent' | 'neutral']> = {
  error: ['Error', 'bad'],
  uninitialized: ['Belum diformat', 'warn'],
  formatting: ['Sedang format', 'accent'],
  unknown: ['Tidak diketahui', 'neutral'],
};

function HddPanel({ s }: { s: Stats }) {
  const rows = s.problemHddDetails;
  return (
    <Panel
      title={
        <span className="flex items-center gap-2">
          <HardDrive className="size-4 text-muted" /> HDD bermasalah
        </span>
      }
      count={rows.length ? `${rows.length} HDD` : undefined}
      subtitle="Status error, abnormal, atau tidak terdeteksi"
    >
      {!rows.length ? (
        <Empty tone="ok">Semua HDD normal</Empty>
      ) : (
        <div className="overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th>DVR</th>
                <th>Lokasi</th>
                <th>HDD</th>
                <th>Kapasitas</th>
                <th>Sisa</th>
                <th>Status</th>
                <th>Update terakhir</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((h) => {
                const [lbl, tone] = HDD_LABEL[h.status] || [h.status, 'bad'];
                return (
                  <tr key={`${h.dvr_id}-${h.hdd_no}`}>
                    <td className="font-medium">{h.dvr_name}</td>
                    <td className="text-[12px] text-muted">{h.dvr_location || '-'}</td>
                    <td className="font-mono text-[12px]">HDD{h.hdd_no}</td>
                    <td className="font-mono text-[12px]">{formatMb(h.capacity_mb)}</td>
                    <td className="font-mono text-[12px]">{formatMb(h.free_space_mb)}</td>
                    <td>
                      <Badge tone={tone}>{lbl}</Badge>
                    </td>
                    <td className="font-mono text-[11px] text-muted">{h.updated_at || '-'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

/* ---------------- DVR offline ---------------- */
function OfflineDvrPanel({ s }: { s: Stats }) {
  const toast = useToast();
  const qc = useQueryClient();
  const refreshAll = useRefreshDvrData();
  const [pinging, setPinging] = useState<number | null>(null);

  const job = useBackgroundJob<JobStatus>('/api/dvr/ping-all/status', {
    onDone: (st) => {
      if (st.completed > 0) toast(`Selesai mengecek ${st.total} DVR: ${st.online} online, ${st.offline} offline`, 'success');
      refreshAll();
    },
    onTick: (_s, tick) => tick % 3 === 0 && qc.invalidateQueries({ queryKey: qk.stats }),
  });

  const pingOffline = async () => {
    try {
      const res = await api<{ message?: string }>('/api/dvr/ping-all', { method: 'POST', body: { syncTime: true, only_offline: true } });
      toast(res.message || 'Pengecekan DVR offline berjalan di background…', 'info');
      job.poll();
    } catch (e) {
      toast(`Gagal: ${(e as Error).message}`, 'error');
    }
  };

  const pingOne = async (id: number) => {
    setPinging(id);
    try {
      const r = await api<{ online: boolean }>(`/api/dvr/${id}/ping`, { method: 'POST' });
      toast(r.online ? 'DVR sekarang online' : 'DVR masih offline', r.online ? 'success' : 'error');
      refreshAll();
    } catch (e) {
      toast(`Gagal ping DVR: ${(e as Error).message}`, 'error');
    } finally {
      setPinging(null);
    }
  };

  const rows = s.offlineDvrDetails;
  return (
    <Panel
      title={
        <span className="flex items-center gap-2">
          <Plug className="size-4 text-muted" /> DVR offline
        </span>
      }
      count={`${rows.length} DVR`}
      countTone={rows.length ? 'bad' : 'ok'}
      subtitle="Diurutkan dari dampak terbesar & paling lama offline"
      actions={
        rows.length > 0 && (
          <Button icon={<Zap className="size-3.5" />} loading={job.running} onClick={pingOffline}>
            {job.running ? `${job.status?.completed}/${job.status?.total} · ${job.status?.online ?? 0} online` : 'Ping semua offline'}
          </Button>
        )
      }
    >
      {!rows.length ? (
        <Empty tone="ok">Semua perangkat DVR online</Empty>
      ) : (
        <div className="overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th>DVR</th>
                <th>Alamat</th>
                <th>Wilayah · Lokasi</th>
                <th>Kamera terdampak</th>
                <th>Cek terakhir</th>
                <th>Catatan</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.id}>
                  <td>
                    <div className="flex items-center gap-2 font-medium">
                      <span className="led led-bad" />
                      {d.name}
                    </div>
                  </td>
                  <td className="font-mono text-[12px] text-ink-2">
                    {d.ip_address}:{d.port || 80}
                  </td>
                  <td className="text-[12px]">
                    <div>{d.region_name}</div>
                    <div className="text-muted">{d.location_name || d.location || '-'}</div>
                  </td>
                  <td>
                    <Badge tone="warn">{d.total_cameras || 0} kamera</Badge>
                  </td>
                  <td className="text-[12px] text-muted" title={d.last_check || ''}>
                    {d.last_check ? `${timeSince(d.last_check)} lalu` : 'Belum pernah'}
                  </td>
                  <td className="max-w-[260px] text-[12px] text-muted">{d.notes || '–'}</td>
                  <td className="text-right">
                    <Button size="xs" icon={<RefreshCw className="size-3" />} loading={pinging === d.id} onClick={() => pingOne(d.id)}>
                      Ping
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

/* ---------------- Kamera offline ---------------- */
function OfflineCamPanel({ s }: { s: Stats }) {
  const [mode, setMode] = useState<'loss' | 'all'>('loss');
  const rows = useMemo(() => (mode === 'loss' ? s.offlineCameraDetails.filter((c) => c.dvr_status === 'online') : s.offlineCameraDetails), [s, mode]);
  // hitung rowspan per DVR (data sudah terurut per DVR dari backend)
  const spans = useMemo(() => {
    const m = new Map<number, number>();
    rows.forEach((c) => m.set(c.dvr_id, (m.get(c.dvr_id) || 0) + 1));
    return m;
  }, [rows]);

  return (
    <Panel
      title={
        <span className="flex items-center gap-2">
          <CameraOff className="size-4 text-muted" /> Kamera offline
        </span>
      }
      count={`${rows.length} kamera`}
      countTone={rows.length ? 'bad' : 'ok'}
      subtitle="Video loss atau kamera bermasalah — isi catatan untuk tim support"
      actions={
        <Segmented
          value={mode}
          onChange={setMode}
          options={[
            { value: 'loss', label: <>Loss di DVR online <span className="font-mono text-muted">{s.offlineCamerasOnOnlineDVR}</span></> },
            { value: 'all', label: <>Semua <span className="font-mono text-muted">{s.totalOfflineCameras}</span></> },
          ]}
        />
      }
    >
      {!rows.length ? (
        <Empty tone="ok">{mode === 'loss' ? 'Tidak ada kamera loss pada DVR yang online' : 'Semua kamera online'}</Empty>
      ) : (
        <div className="max-h-[560px] overflow-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th>DVR</th>
                <th>Lokasi</th>
                <th>Channel</th>
                <th>Nama kamera</th>
                <th>Mati sejak</th>
                <th>Catatan tim support</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c, i) => {
                const first = i === 0 || rows[i - 1].dvr_id !== c.dvr_id;
                return (
                  <tr key={`${c.dvr_id}-${c.channel_no}`}>
                    {first && (
                      <>
                        <td rowSpan={spans.get(c.dvr_id)} className="border-r border-line !align-top">
                          <div className="font-medium">{c.dvr_name}</div>
                          <div className="mt-1">
                            <Badge tone={c.dvr_status === 'offline' ? 'bad' : 'ok'}>DVR {c.dvr_status === 'offline' ? 'offline' : 'online'}</Badge>
                          </div>
                        </td>
                        <td rowSpan={spans.get(c.dvr_id)} className="border-r border-line !align-top text-[12px] text-muted">
                          {c.dvr_location || '-'}
                        </td>
                      </>
                    )}
                    <td className="font-mono text-[12px]">CH {c.channel_no}</td>
                    <td className="text-[13px]">{c.cam_name}</td>
                    <td className="text-[12px] text-muted" title={c.went_offline_at || ''}>
                      {c.went_offline_at ? timeSince(c.went_offline_at) : '-'}
                    </td>
                    <td>
                      <NoteInput key={c.downtime_log_id ?? `x${i}`} logId={c.downtime_log_id} initial={c.note} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

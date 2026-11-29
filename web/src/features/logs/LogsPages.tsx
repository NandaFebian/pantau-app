import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw, Search } from 'lucide-react';
import { Page } from '@/components/layout/AppShell';
import { Badge, Button, Empty, Loading, Panel, Segmented } from '@/components/ui/primitives';
import { NoteInput } from '@/components/NoteInput';
import { api } from '@/lib/api';
import { cn, timeSince } from '@/lib/format';
import type { ActivityLog, DowntimeLog } from '@/lib/types';

const ACTION_TONE: Record<string, 'ok' | 'neutral' | 'accent' | 'bad' | 'warn'> = {
  LOGIN: 'ok',
  LOGOUT: 'neutral',
  ADD_DVR: 'accent',
  DELETE_DVR: 'bad',
  ADD_USER: 'accent',
  RESET_PASSWORD: 'warn',
  GRANT_ACCESS: 'warn',
};

export function ActivityLogPage() {
  const { data, isLoading, refetch, isFetching } = useQuery({ queryKey: ['activity-logs'], queryFn: () => api<ActivityLog[]>('/api/access/logs?limit=100') });
  const [q, setQ] = useState('');
  const rows = useMemo(() => {
    const s = q.toLowerCase().trim();
    return !s || !data ? data : data.filter((l) => `${l.username} ${l.action} ${l.detail}`.toLowerCase().includes(s));
  }, [data, q]);

  return (
    <Page>
      <Panel
        title="Log aktivitas"
        subtitle="100 aktivitas terbaru"
        actions={
          <>
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" />
              <input className="field !w-[220px] !pl-8" placeholder="Filter user, aksi, detail…" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            <Button icon={<RefreshCw className={cn('size-3.5', isFetching && 'animate-spin')} />} onClick={() => refetch()}>
              Muat ulang
            </Button>
          </>
        }
      >
        {isLoading ? (
          <Loading />
        ) : !rows?.length ? (
          <Empty>Belum ada aktivitas</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Waktu</th>
                  <th>User</th>
                  <th>Aksi</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((l) => (
                  <tr key={l.id}>
                    <td className="font-mono text-[11.5px] whitespace-nowrap text-muted">{l.created_at}</td>
                    <td className="font-medium">{l.username || 'System'}</td>
                    <td>
                      <Badge tone={ACTION_TONE[l.action] || 'neutral'} className="font-mono !text-[10.5px]">
                        {l.action}
                      </Badge>
                    </td>
                    <td className="text-[12.5px] text-ink-2">{l.detail || '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </Page>
  );
}

export function DowntimeLogPage() {
  const [status, setStatus] = useState<'open' | 'all'>('open');
  const { data, isLoading, refetch, isFetching } = useQuery({
    queryKey: ['downtime', status],
    queryFn: () => api<DowntimeLog[]>(`/api/dvr/camera-downtime?status=${status}&limit=300`),
  });

  return (
    <Page>
      <Panel
        title="Log kamera mati"
        count={data ? `${data.length} catatan` : undefined}
        countTone={status === 'open' && data?.length ? 'bad' : 'neutral'}
        actions={
          <>
            <Segmented
              value={status}
              onChange={setStatus}
              options={[
                { value: 'open', label: 'Masih offline' },
                { value: 'all', label: 'Semua riwayat' },
              ]}
            />
            <Button icon={<RefreshCw className={cn('size-3.5', isFetching && 'animate-spin')} />} onClick={() => refetch()}>
              Muat ulang
            </Button>
          </>
        }
      >
        {isLoading ? (
          <Loading />
        ) : !data?.length ? (
          <Empty tone="ok">{status === 'open' ? 'Tidak ada kamera yang sedang offline' : 'Belum ada riwayat'}</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>DVR</th>
                  <th>Lokasi</th>
                  <th>Ch</th>
                  <th>Kamera</th>
                  <th>Mati sejak</th>
                  <th>Nyala kembali</th>
                  <th>Durasi</th>
                  <th>Catatan</th>
                </tr>
              </thead>
              <tbody>
                {data.map((l) => (
                  <tr key={l.id}>
                    <td className="font-medium">{l.dvr_name}</td>
                    <td className="text-[12px] text-muted">{l.dvr_location || '-'}</td>
                    <td className="font-mono text-[12px]">{l.channel_no}</td>
                    <td className="text-[12.5px]">{l.cam_name}</td>
                    <td className="font-mono text-[11.5px] whitespace-nowrap text-muted">{l.went_offline_at}</td>
                    <td className="font-mono text-[11.5px] whitespace-nowrap">{l.came_online_at ? <span className="text-muted">{l.came_online_at}</span> : <Badge tone="bad">Masih offline</Badge>}</td>
                    <td className="text-[12px] whitespace-nowrap">{l.came_online_at ? durationBetween(l.went_offline_at, l.came_online_at) : timeSince(l.went_offline_at)}</td>
                    <td>
                      <NoteInput logId={l.id} initial={l.note} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </Page>
  );
}

/** Durasi insiden yang sudah selesai (UI lama keliru menghitung sampai "sekarang"). */
function durationBetween(from: string, to: string) {
  const a = new Date(from.replace(' ', 'T')).getTime();
  const b = new Date(to.replace(' ', 'T')).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return '-';
  const mins = Math.max(0, Math.floor((b - a) / 60000));
  if (mins < 60) return `${mins} menit`;
  const h = Math.floor(mins / 60);
  if (h < 24) return `${h} jam${mins % 60 ? ` ${mins % 60} menit` : ''}`;
  return `${Math.floor(h / 24)} hari${h % 24 ? ` ${h % 24} jam` : ''}`;
}

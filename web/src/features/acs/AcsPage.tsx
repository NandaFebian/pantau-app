import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import { Page } from '@/components/layout/AppShell';
import { Badge, Button, Callout, Empty, Loading, Panel, Segmented } from '@/components/ui/primitives';
import { api } from '@/lib/api';
import { cn } from '@/lib/format';

/* ---------- Tipe respons /api/acs ---------- */
interface AcsEvent {
  major: number;
  minor: number;
  time: string;
  name?: string;
  employeeNoString?: string;
  cardNo?: string;
  doorNo?: number;
  currentVerifyMode?: string;
  attendanceStatus?: string;
  mask?: string;
  [k: string]: unknown;
}
interface EventsResp { from: string; to: string; total: number; page: number; size: number; events: AcsEvent[] }
interface ListResp<T> { total: number; page: number; size: number; items: T[] }
interface AcsUser {
  employeeNo: string;
  name?: string;
  userType?: string;
  gender?: string;
  Valid?: { enable?: boolean; beginTime?: string; endTime?: string };
  numOfCard?: number;
  numOfFace?: number;
  numOfFP?: number;
  doorRight?: string;
}
interface AcsCard { employeeNo?: string; cardNo: string; cardType?: string }
interface Section { key: string; title: string; data: unknown; error: string | null }
interface OverviewResp { host: string; checked_at: string; sections: Section[] }

type Tab = 'events' | 'users' | 'cards' | 'device';

// Kode event Hikvision yang umum (major 5 = event akses). Kode lain ditampilkan apa adanya.
const MINOR: Record<number, { label: string; tone: 'ok' | 'bad' | 'neutral' }> = {
  1: { label: 'Kartu valid', tone: 'ok' },
  9: { label: 'Kartu tidak terdaftar', tone: 'bad' },
  21: { label: 'Kunci pintu terbuka', tone: 'neutral' },
  22: { label: 'Kunci pintu tertutup', tone: 'neutral' },
  38: { label: 'Sidik jari cocok', tone: 'ok' },
  39: { label: 'Sidik jari tidak cocok', tone: 'bad' },
  75: { label: 'Wajah cocok', tone: 'ok' },
  76: { label: 'Wajah tidak cocok', tone: 'bad' },
};
const MAJOR: Record<number, string> = { 1: 'Alarm', 2: 'Gangguan', 3: 'Operasi', 5: 'Event' };

const todayWita = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
const fmtTime = (t?: string) => (t ? t.replace('T', ' ').slice(0, 19) : '-');

export function AcsPage() {
  const [tab, setTab] = useState<Tab>('events');
  return (
    <Page>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[18px] font-semibold tracking-tight">Access Control</h1>
          <p className="text-[12.5px] text-muted">Aktivitas dan data dari perangkat Hikvision access control.</p>
        </div>
        <Segmented<Tab>
          value={tab}
          onChange={setTab}
          options={[
            { value: 'events', label: 'Aktivitas' },
            { value: 'users', label: 'Pengguna' },
            { value: 'cards', label: 'Kartu' },
            { value: 'device', label: 'Perangkat' },
          ]}
        />
      </div>
      {tab === 'events' && <EventsTab />}
      {tab === 'users' && <UsersTab />}
      {tab === 'cards' && <CardsTab />}
      {tab === 'device' && <DeviceTab />}
    </Page>
  );
}

function Pager({ page, size, total, onPage }: { page: number; size: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / size));
  return (
    <div className="flex items-center gap-1.5 text-[12px] text-muted">
      <Button aria-label="Halaman sebelumnya" icon={<ChevronLeft className="size-3.5" />} disabled={page <= 0} onClick={() => onPage(page - 1)} />
      <span className="tabular-nums">
        {page + 1} / {pages}
      </span>
      <Button aria-label="Halaman berikutnya" icon={<ChevronRight className="size-3.5" />} disabled={page + 1 >= pages} onClick={() => onPage(page + 1)} />
    </div>
  );
}

function RefreshButton({ busy, onClick }: { busy: boolean; onClick: () => void }) {
  return (
    <Button icon={<RefreshCw className={cn('size-3.5', busy && 'animate-spin')} />} onClick={onClick}>
      Muat ulang
    </Button>
  );
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/* ---------- Aktivitas ---------- */
function EventsTab() {
  const [from, setFrom] = useState(todayWita);
  const [to, setTo] = useState(todayWita);
  const [page, setPage] = useState(0);
  const live = page === 0 && to === todayWita();
  const q = useQuery({
    queryKey: ['acs-events', from, to, page],
    queryFn: () => api<EventsResp>(`/api/acs/events?from=${from}&to=${to}&page=${page}`),
    refetchInterval: live ? 30_000 : false,
    retry: false,
  });

  const setRange = (f: string, t: string) => {
    setFrom(f);
    setTo(t < f ? f : t);
    setPage(0);
  };

  return (
    <Panel
      title="Aktivitas"
      count={q.data ? q.data.total : undefined}
      countTone="neutral"
      subtitle={live ? 'Terbaru di atas · diperbarui tiap 30 detik' : 'Terbaru di atas'}
      actions={
        <>
          <label className="flex items-center gap-1.5 text-[12px] text-muted">
            Dari
            <input type="date" className="field w-auto!" value={from} max={todayWita()} onChange={(e) => setRange(e.target.value, to)} />
          </label>
          <label className="flex items-center gap-1.5 text-[12px] text-muted">
            s/d
            <input type="date" className="field w-auto!" value={to} min={from} max={todayWita()} onChange={(e) => setRange(from, e.target.value)} />
          </label>
          <RefreshButton busy={q.isFetching} onClick={() => q.refetch()} />
          {q.data && <Pager page={page} size={q.data.size} total={q.data.total} onPage={setPage} />}
        </>
      }
    >
      {q.isLoading ? (
        <Loading label="Membaca event dari perangkat…" />
      ) : q.isError ? (
        <Empty tone="bad">{errMsg(q.error)}</Empty>
      ) : !q.data?.events.length ? (
        <Empty>Tidak ada aktivitas pada rentang tanggal ini</Empty>
      ) : (
        <table className="data-table">
          <thead>
            <tr>
              <th>Waktu</th>
              <th>Kejadian</th>
              <th>Nama</th>
              <th>No. karyawan</th>
              <th>No. kartu</th>
              <th>Pintu</th>
              <th>Metode</th>
              <th>Absensi</th>
            </tr>
          </thead>
          <tbody>
            {q.data.events.map((e, i) => {
              const m = e.major === 5 ? MINOR[e.minor] : undefined;
              return (
                <tr key={`${e.time}-${i}`}>
                  <td className="font-mono text-[12px] whitespace-nowrap tabular-nums">{fmtTime(e.time)}</td>
                  <td>
                    {m ? (
                      <Badge tone={m.tone}>{m.label}</Badge>
                    ) : (
                      <span className="text-muted" title="Kode major/minor dari perangkat">
                        {MAJOR[e.major] || `Major ${e.major}`} · kode {e.minor}
                      </span>
                    )}
                  </td>
                  <td>{e.name || <span className="text-faint">-</span>}</td>
                  <td className="font-mono text-[12px]">{e.employeeNoString || '-'}</td>
                  <td className="font-mono text-[12px]">{e.cardNo || '-'}</td>
                  <td className="tabular-nums">{e.doorNo ?? '-'}</td>
                  <td className="text-[12px]">{e.currentVerifyMode || '-'}</td>
                  <td className="text-[12px]">{e.attendanceStatus && e.attendanceStatus !== 'undefined' ? e.attendanceStatus : '-'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Panel>
  );
}

/* ---------- Pengguna ---------- */
function UsersTab() {
  const [page, setPage] = useState(0);
  const q = useQuery({ queryKey: ['acs-users', page], queryFn: () => api<ListResp<AcsUser>>(`/api/acs/users?page=${page}`), retry: false });
  return (
    <Panel
      title="Pengguna terdaftar"
      count={q.data?.total}
      countTone="neutral"
      actions={
        <>
          <RefreshButton busy={q.isFetching} onClick={() => q.refetch()} />
          {q.data && <Pager page={page} size={q.data.size} total={q.data.total} onPage={setPage} />}
        </>
      }
    >
      {q.isLoading ? (
        <Loading />
      ) : q.isError ? (
        <Empty tone="bad">{errMsg(q.error)}</Empty>
      ) : !q.data?.items.length ? (
        <Empty>Belum ada pengguna di perangkat</Empty>
      ) : (
        <table className="data-table">
          <thead>
            <tr>
              <th>No. karyawan</th>
              <th>Nama</th>
              <th>Tipe</th>
              <th>Berlaku</th>
              <th className="text-right">Kartu</th>
              <th className="text-right">Wajah</th>
              <th className="text-right">Sidik jari</th>
              <th>Hak pintu</th>
            </tr>
          </thead>
          <tbody>
            {q.data.items.map((u) => (
              <tr key={u.employeeNo}>
                <td className="font-mono text-[12px]">{u.employeeNo}</td>
                <td>{u.name || '-'}</td>
                <td className="text-[12px]">{u.userType || '-'}</td>
                <td className="text-[12px] whitespace-nowrap">
                  {u.Valid?.enable === false ? (
                    <span className="text-muted">Tanpa batas</span>
                  ) : (
                    <>
                      {fmtTime(u.Valid?.beginTime).slice(0, 10)} s/d {fmtTime(u.Valid?.endTime).slice(0, 10)}
                    </>
                  )}
                </td>
                <td className="text-right tabular-nums">{u.numOfCard ?? '-'}</td>
                <td className="text-right tabular-nums">{u.numOfFace ?? '-'}</td>
                <td className="text-right tabular-nums">{u.numOfFP ?? '-'}</td>
                <td className="font-mono text-[12px]">{u.doorRight || '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
}

/* ---------- Kartu ---------- */
function CardsTab() {
  const [page, setPage] = useState(0);
  const q = useQuery({ queryKey: ['acs-cards', page], queryFn: () => api<ListResp<AcsCard>>(`/api/acs/cards?page=${page}`), retry: false });
  return (
    <Panel
      title="Kartu terdaftar"
      count={q.data?.total}
      countTone="neutral"
      actions={
        <>
          <RefreshButton busy={q.isFetching} onClick={() => q.refetch()} />
          {q.data && <Pager page={page} size={q.data.size} total={q.data.total} onPage={setPage} />}
        </>
      }
    >
      {q.isLoading ? (
        <Loading />
      ) : q.isError ? (
        <Empty tone="bad">{errMsg(q.error)}</Empty>
      ) : !q.data?.items.length ? (
        <Empty>Belum ada kartu di perangkat</Empty>
      ) : (
        <table className="data-table">
          <thead>
            <tr>
              <th>No. kartu</th>
              <th>No. karyawan</th>
              <th>Tipe kartu</th>
            </tr>
          </thead>
          <tbody>
            {q.data.items.map((c) => (
              <tr key={c.cardNo}>
                <td className="font-mono text-[12px]">{c.cardNo}</td>
                <td className="font-mono text-[12px]">{c.employeeNo || '-'}</td>
                <td className="text-[12px]">{c.cardType || '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
}

/* ---------- Perangkat: semua data status & konfigurasi ---------- */
// Objek bertingkat -> baris "a.b.0.c = nilai" supaya semua field dari perangkat terlihat.
function flatten(value: unknown, prefix = '', out: Array<[string, string]> = []) {
  if (value === null || value === undefined) {
    out.push([prefix || '(kosong)', '-']);
  } else if (Array.isArray(value)) {
    if (!value.length) out.push([prefix, '[]']);
    value.forEach((v, i) => flatten(v, prefix ? `${prefix}.${i}` : String(i), out));
  } else if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (!entries.length) out.push([prefix, '{}']);
    entries.forEach(([k, v]) => flatten(v, prefix ? `${prefix}.${k}` : k, out));
  } else {
    out.push([prefix, String(value)]);
  }
  return out;
}

function DeviceTab() {
  const q = useQuery({ queryKey: ['acs-overview'], queryFn: () => api<OverviewResp>('/api/acs/overview'), retry: false });
  const sections = useMemo(() => (q.data?.sections || []).map((s) => ({ ...s, rows: s.data ? flatten(s.data) : [] })), [q.data]);

  if (q.isLoading) return <Panel title="Perangkat"><Loading label="Membaca data perangkat…" /></Panel>;
  if (q.isError) return <Callout tone="bad">{errMsg(q.error)}</Callout>;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-muted">
        <span>
          Perangkat <span className="font-mono text-ink-2">{q.data?.host}</span>
        </span>
        <RefreshButton busy={q.isFetching} onClick={() => q.refetch()} />
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        {sections.map((s) => (
          <Panel key={s.key} title={s.title} subtitle={s.error ? undefined : `${s.rows.length} data`}>
            {s.error ? (
              <p className="px-4 py-3 text-[12.5px] text-muted">{s.error}</p>
            ) : (
              <dl className="grid max-h-90 grid-cols-[minmax(10rem,auto)_1fr] overflow-y-auto text-[12.5px]">
                {s.rows.map(([k, v]) => (
                  <div key={k} className="contents">
                    <dt className="border-b border-line px-4 py-1.5 font-mono text-[11.5px] text-muted">{k}</dt>
                    <dd className="border-b border-line px-4 py-1.5 break-all text-ink">{v}</dd>
                  </div>
                ))}
              </dl>
            )}
          </Panel>
        ))}
      </div>
    </>
  );
}

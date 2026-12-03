import { Fragment, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowUp,
  CalendarDays,
  Camera,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  Clock,
  Globe,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  UserCog,
  Zap,
} from 'lucide-react';
import { Page } from '@/components/layout/AppShell';
import { Badge, Button, Empty, Loading, Panel, StatusBadge } from '@/components/ui/primitives';
import { Menu, type MenuEntry } from '@/components/ui/Menu';
import { useFeedback } from '@/components/ui/feedback';
import { HddBars, ProtocolBadge, RecordingBadge, TimeSyncBadge } from '@/components/camera/badges';
import { CameraCard, CameraGrid } from '@/components/camera/CameraCard';
import { useAuth } from '@/auth/AuthContext';
import { api } from '@/lib/api';
import { qk, useBackgroundJob, useDvrs, useLocations, useRefreshDvrData, useRegions, useStorageAll, useTimeStatus } from '@/lib/queries';
import { cn } from '@/lib/format';
import type { Camera as Cam, Disk, Dvr, JobStatus } from '@/lib/types';
import { QUICK_FILTERS, SORT_OPTIONS, nextSort, parseCol, sortDvrs, sortLabel, type ColKey, type QuickFilter, type SortMode } from './sorting';
import { DvrFormModal } from './DvrFormModal';
import { DvrUsersModal } from './DvrUsersModal';
import { BulkNtpModal } from './BulkNtpModal';
import { ImportCsvModal } from './ImportCsvModal';

const PAGE_SIZES = [25, 50, 100] as const;

function Pagination({
  page,
  pageCount,
  pageSize,
  total,
  onPage,
  onPageSize,
}: {
  page: number;
  pageCount: number;
  pageSize: number;
  total: number;
  onPage: (p: number) => void;
  onPageSize: (n: number) => void;
}) {
  const first = (page - 1) * pageSize + 1;
  const last = Math.min(page * pageSize, total);
  return (
    <nav aria-label="Navigasi halaman DVR" className="flex flex-wrap items-center gap-3 text-[12px] text-muted">
      <span className="font-mono tabular-nums">
        {first}–{last} dari {total} DVR
      </span>
      <label className="flex items-center gap-1.5">
        Per halaman
        <select className="field w-auto!" value={pageSize} onChange={(e) => onPageSize(Number(e.target.value))}>
          {PAGE_SIZES.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </label>
      <div className="ml-auto flex items-center gap-1.5">
        <Button size="xs" icon={<ChevronLeft className="size-3" />} disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Halaman sebelumnya">
          Sebelumnya
        </Button>
        <span className="px-1 font-mono tabular-nums">
          {page} / {pageCount}
        </span>
        <Button size="xs" disabled={page >= pageCount} onClick={() => onPage(page + 1)} aria-label="Halaman berikutnya">
          Berikutnya
          <ChevronRight className="size-3" />
        </Button>
      </div>
    </nav>
  );
}

export function DvrTablePage() {
  const { perms, isSuperadmin } = useAuth();
  const { toast, confirm } = useFeedback();
  const qc = useQueryClient();
  const refreshAll = useRefreshDvrData();
  const canManage = !!perms?.canManageDvr;

  const [regionId, setRegionId] = useState('');
  const [sort, setSort] = useState<SortMode>('default');
  const [query, setQuery] = useState('');
  const [quick, setQuick] = useState<QuickFilter>('all');
  const [expanded, setExpanded] = useState<Set<number>>(new Set());

  const [formDvr, setFormDvr] = useState<Dvr | 'new' | null>(null);
  const [usersDvr, setUsersDvr] = useState<Dvr | null>(null);
  const [ntpOpen, setNtpOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const { data: regions = [] } = useRegions();
  const { data: locations = [] } = useLocations();
  const { data: dvrs, isLoading } = useDvrs(regionId);
  const { data: storage = {} } = useStorageAll();
  const { data: timeStatus, dataUpdatedAt: tsAt } = useTimeStatus();

  const invalidateDvrs = () => qc.invalidateQueries({ queryKey: qk.dvrsAll });

  /* ---- background jobs ---- */
  const pingJob = useBackgroundJob<JobStatus>('/api/dvr/ping-all/status', {
    onTick: (_s, t) => t % 3 === 0 && invalidateDvrs(),
    onDone: (st) => {
      if (st.completed > 0) toast(`Selesai mengecek ${st.total} DVR: ${st.online} online, ${st.offline} offline`, 'success');
      refreshAll();
    },
  });
  const syncJob = useBackgroundJob<JobStatus>('/api/dvr/sync-time-all/status', {
    onDone: (st) => {
      if (st.total > 0) toast(`Sync waktu selesai: ${st.success} berhasil, ${st.failed} gagal`, st.failed ? 'info' : 'success');
      refreshAll();
    },
  });
  const recJob = useBackgroundJob<JobStatus>('/api/dvr/check-recording-all/status', {
    onTick: (_s, t) => t % 4 === 0 && invalidateDvrs(),
    onDone: (st) => {
      if (st.total > 0) toast(`Cek rekaman selesai: ${st.success} berhasil, ${st.failed} gagal`, 'success');
      invalidateDvrs();
      qc.invalidateQueries({ queryKey: ['cameras'] });
      qc.invalidateQueries({ queryKey: qk.gallery });
    },
  });

  const startJob = async (path: string, body: object, job: { poll: () => void }, startMsg: string) => {
    toast(startMsg);
    try {
      const res = await api<{ message?: string }>(path, { method: 'POST', body });
      toast(res.message || 'Berjalan di background…', 'info');
      job.poll();
    } catch (e) {
      toast(`Gagal: ${(e as Error).message}`, 'error');
    }
  };
  const region = regionId ? { region_id: regionId } : {};

  /* ---- per-DVR actions ---- */
  const act = async (fn: () => Promise<unknown>, okMsg: string | ((r: never) => string), pending?: string) => {
    if (pending) toast(pending);
    try {
      const r = await fn();
      toast(typeof okMsg === 'string' ? okMsg : okMsg(r as never), 'success');
      refreshAll();
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };
  const pingDvr = (d: Dvr) =>
    act(
      () => api<{ online: boolean }>(`/api/dvr/${d.id}/ping`, { method: 'POST' }),
      (r: { online: boolean }) => (r.online ? `${d.name} online` : `${d.name} tidak dapat dihubungi`),
      `Mengecek koneksi ${d.name}…`,
    );
  const syncTime = (d: Dvr) => act(() => api(`/api/dvr/${d.id}/sync-time`, { method: 'POST' }), 'Jam DVR berhasil disinkronkan', 'Menyinkronkan jam DVR…');
  type RecResult = { hasRecording: boolean; cameras_total: number; cameras_with_recording: number; cameras_failed: number };
  const checkRec = (d: Dvr) =>
    act(
      async () => {
        const r = await api<RecResult>(`/api/dvr/${d.id}/check-recording`, { method: 'POST' });
        qc.invalidateQueries({ queryKey: qk.cameras(d.id) });
        qc.invalidateQueries({ queryKey: qk.gallery });
        return r;
      },
      (r: RecResult) =>
        `${d.name}: ${r.cameras_with_recording}/${r.cameras_total} kamera punya rekaman` + (r.cameras_failed ? `, ${r.cameras_failed} gagal dicek` : ''),
      'Mengecek rentang rekaman tiap kamera di DVR…',
    );
  const deleteDvr = async (d: Dvr) => {
    if (!(await confirm({ title: `Hapus DVR "${d.name}"?`, message: 'Data kamera milik DVR ini juga akan dihapus. Tindakan ini tidak dapat dibatalkan.', danger: true, confirmLabel: 'Hapus DVR' })))
      return;
    act(() => api(`/api/dvr/${d.id}`, { method: 'DELETE' }), 'DVR berhasil dihapus');
  };

  const toggle = (id: number) =>
    setExpanded((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  /* ---- filter + grouping ---- */
  const searched = useMemo(() => {
    const q = query.toLowerCase().trim();
    if (!dvrs) return [];
    if (!q) return dvrs;
    return dvrs.filter((d) => d.name.toLowerCase().includes(q) || d.ip_address.includes(q) || (d.location || '').toLowerCase().includes(q));
  }, [dvrs, query]);

  // Jumlah per filter cepat dihitung dari hasil pencarian, supaya angka di chip = hasil kalau diklik
  const quickCounts = useMemo(
    () => Object.fromEntries(QUICK_FILTERS.map((f) => [f.value, searched.filter((d) => f.match(d, storage[d.id] || [])).length])) as Record<string, number>,
    [searched, storage],
  );

  const filtered = useMemo(() => {
    const f = QUICK_FILTERS.find((x) => x.value === quick);
    return f ? searched.filter((d) => f.match(d, storage[d.id] || [])) : searched;
  }, [searched, quick, storage]);

  const groups = useMemo(() => {
    if (sort !== 'default') return [{ key: sortLabel(sort), flat: true, list: sortDvrs(filtered, sort, storage) }];
    const m = new Map<string, Dvr[]>();
    filtered.forEach((d) => {
      const k = d.location || 'Tanpa lokasi';
      m.set(k, [...(m.get(k) || []), d]);
    });
    const order = locations.map((l) => l.name);
    return [...m.keys()]
      .sort((a, b) => {
        const ia = order.indexOf(a);
        const ib = order.indexOf(b);
        if (ia === -1 && ib === -1) return a.localeCompare(b);
        if (ia === -1) return 1;
        if (ib === -1) return -1;
        return ia - ib;
      })
      .map((k) => ({ key: k, flat: false, list: sortDvrs(m.get(k)!, sort, storage) }));
  }, [filtered, sort, storage, locations]);

  /* ---- pagination: halaman memotong urutan DVR lintas grup; ringkasan grup tetap dari seluruh isi grup ---- */
  const [pageSize, setPageSize] = useState<number>(PAGE_SIZES[0]);
  // Ganti filter/urutan/ukuran halaman -> kembali ke halaman 1
  const pageKey = `${query}|${regionId}|${sort}|${quick}|${pageSize}`;
  const [pageState, setPageState] = useState({ key: pageKey, page: 1 });
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const page = Math.min(pageState.key === pageKey ? pageState.page : 1, pageCount);
  const setPage = (p: number) => setPageState({ key: pageKey, page: p });

  const pageGroups = useMemo(() => {
    const start = (page - 1) * pageSize;
    const end = start + pageSize;
    let offset = 0;
    return groups
      .map((g) => {
        const from = offset;
        offset += g.list.length;
        return { ...g, rows: g.list.slice(Math.max(0, start - from), Math.max(0, end - from)) };
      })
      .filter((g) => g.rows.length > 0);
  }, [groups, page, pageSize]);

  const ts = useMemo(() => {
    const list = timeStatus?.devices || [];
    return {
      synced: list.filter((r) => r.time_diff_seconds != null && Math.abs(r.time_diff_seconds) <= 300).length,
      drift: list.filter((r) => r.time_diff_seconds != null && Math.abs(r.time_diff_seconds) > 300).length,
      unknown: list.filter((r) => r.time_diff_seconds == null).length,
    };
  }, [timeStatus]);

  const menuFor = (d: Dvr): MenuEntry[] => {
    const validIp = d.ip_address && d.ip_address !== '0.0.0.0';
    return [
      { label: expanded.has(d.id) ? 'Sembunyikan kamera' : 'Lihat thumbnail kamera', icon: <Camera />, onSelect: () => toggle(d.id) },
      { label: 'Ping / cek status', icon: <RefreshCw />, onSelect: () => pingDvr(d) },
      { label: 'Sinkronkan waktu', icon: <Clock />, onSelect: () => syncTime(d) },
      { label: 'Cek tanggal rekaman', icon: <CalendarDays />, onSelect: () => checkRec(d) },
      { label: 'Buka web DVR', icon: <Globe />, href: `http://${encodeURIComponent(d.ip_address)}:${d.port || 80}`, hidden: !validIp },
      'sep',
      { label: 'Edit DVR', icon: <Pencil />, onSelect: () => setFormDvr(d), hidden: !canManage },
      { label: 'Kelola user DVR', icon: <UserCog />, onSelect: () => setUsersDvr(d), hidden: !canManage || d.protocol === 'onvif' },
      'sep',
      { label: 'Hapus DVR', icon: <Trash2 />, tone: 'danger', onSelect: () => deleteDvr(d), hidden: !isSuperadmin },
    ];
  };

  const jobLabel = (j: { running: boolean; status: JobStatus | null }, idle: string) => (j.running ? `${j.status?.completed ?? 0}/${j.status?.total ?? 0}` : idle);

  return (
    <Page>
      {/* Toolbar */}
      {/* Mobile: grid 2 kolom (cari penuh, 2 dropdown sejajar, 2 tombol sama lebar). sm+: satu baris flex. */}
      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
        <div className="relative col-span-2 sm:min-w-55 sm:flex-1 sm:max-w-[320px]">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" />
          <input className="field pl-8!" placeholder="Cari nama DVR, IP, lokasi…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <select className="field min-w-0 sm:w-auto!" aria-label="Wilayah" value={regionId} onChange={(e) => setRegionId(e.target.value)}>
          <option value="">Semua wilayah</option>
          {regions.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
        <select className="field min-w-0 sm:w-auto!" aria-label="Urutan" value={sort} onChange={(e) => setSort(e.target.value as SortMode)}>
          {SORT_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
          {!SORT_OPTIONS.some((o) => o.value === sort) && <option value={sort}>{sortLabel(sort)}</option>}
        </select>
        {canManage && (
          <div className="col-span-2 grid grid-cols-2 gap-2 sm:ml-auto sm:flex sm:items-center">
            <Button icon={<Upload className="size-3.5" />} onClick={() => setImportOpen(true)}>
              Import CSV
            </Button>
            <Button variant="primary" icon={<Plus className="size-3.5" />} onClick={() => setFormDvr('new')}>
              Tambah DVR
            </Button>
          </div>
        )}
      </div>

      {/* Filter cepat */}
      {/* Mobile: satu baris yang bisa digeser horizontal. sm+: membungkus. */}
      <div className="-mx-1 flex items-center gap-1.5 overflow-x-auto px-1 pb-0.5 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0" role="group" aria-label="Filter cepat">
        <span className="eyebrow mr-1 hidden shrink-0 sm:inline">Tampilkan</span>
        {[{ value: 'all' as const, label: 'Semua', count: searched.length }, ...QUICK_FILTERS.map((f) => ({ ...f, count: quickCounts[f.value] }))].map((f) => (
          <button
            key={f.value}
            type="button"
            aria-pressed={quick === f.value}
            onClick={() => setQuick(f.value)}
            className={cn(
              'inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] whitespace-nowrap transition-colors',
              quick === f.value ? 'border-ink bg-ink text-surface' : 'border-line bg-surface text-ink-2 hover:bg-surface-2',
            )}
          >
            {f.label}
            <span className="font-mono text-[11px] tabular-nums opacity-70">{f.count}</span>
          </button>
        ))}
      </div>

      {/* Operasi massal */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2.5">
        <span className="eyebrow mr-1">Operasi massal</span>
        <Button
          size="xs"
          icon={<Zap className="size-3" />}
          loading={pingJob.running}
          onClick={() => startJob('/api/dvr/ping-all', { syncTime: true, only_offline: true, ...region }, pingJob, 'Memeriksa DVR yang sedang offline…')}
        >
          {jobLabel(pingJob, 'Ping DVR offline')}
        </Button>
        <Button
          size="xs"
          icon={<RefreshCw className="size-3" />}
          disabled={pingJob.running}
          onClick={() => startJob('/api/dvr/ping-all', { syncTime: true, ...region }, pingJob, 'Memulai pengecekan semua DVR (prioritas offline)…')}
        >
          {pingJob.running ? `${pingJob.status?.online ?? 0} online` : 'Cek semua DVR'}
        </Button>
        <Button size="xs" icon={<CalendarDays className="size-3" />} loading={recJob.running} onClick={() => startJob('/api/dvr/check-recording-all', region, recJob, 'Memulai pengecekan tanggal rekaman…')}>
          {jobLabel(recJob, 'Cek rekaman')}
        </Button>
        {canManage && (
          <>
            <Button size="xs" icon={<Clock className="size-3" />} loading={syncJob.running} onClick={() => startJob('/api/dvr/sync-time-all', {}, syncJob, 'Memulai sinkronisasi waktu paralel…')}>
              {jobLabel(syncJob, 'Sync waktu')}
            </Button>
            <Button size="xs" icon={<Globe className="size-3" />} onClick={() => setNtpOpen(true)}>
              Bulk NTP & zona waktu
            </Button>
          </>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px]" title="Selisih jam DVR terhadap server (ambang 5 menit)">
          <span className="flex items-center gap-1.5">
            <span className="led led-ok size-1.5!" /> Sinkron <b className="font-mono font-medium">{ts.synced}</b>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="led led-warn size-1.5!" /> Selisih &gt;5 mnt <b className="font-mono font-medium">{ts.drift}</b>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="led led-idle size-1.5!" /> Belum dicek <b className="font-mono font-medium">{ts.unknown}</b>
          </span>
          {tsAt > 0 && <span className="font-mono text-[11px] text-faint">{new Date(tsAt).toLocaleTimeString('id-ID')}</span>}
        </div>
      </div>

      {isLoading ? (
        <Loading label="Memuat daftar DVR…" />
      ) : !filtered.length ? (
        <Panel>
          <Empty>{dvrs?.length ? 'Tidak ada DVR yang cocok dengan pencarian/filter' : 'Belum ada DVR terdaftar'}</Empty>
        </Panel>
      ) : (
        pageGroups.map((g) => {
          const online = g.list.filter((d) => d.status === 'online').length;
          const cams = g.list.reduce((s, d) => s + (d.installed_cameras || d.channel_count || 0), 0);
          const camsOn = g.list.reduce((s, d) => s + (d.online_cameras || 0), 0);
          const tone = online === g.list.length ? 'online' : online === 0 ? 'offline' : 'warn';
          return (
            <Panel
              key={g.key}
              title={
                <span className="flex items-center gap-2.5">
                  {!g.flat && <span className={cn('led', tone === 'online' ? 'led-ok' : tone === 'offline' ? 'led-bad' : 'led-warn')} />}
                  {g.key}
                </span>
              }
              actions={
                <span className="font-mono text-[11.5px] text-muted tabular-nums">
                  {g.flat ? `${g.list.length} DVR` : `${online}/${g.list.length} DVR online · ${camsOn}/${cams} kamera`}
                </span>
              }
            >
              <table className="data-table [&_td]:px-2.5 [&_th]:px-2.5">
                <thead>
                  <tr>
                    <th className="w-8" />
                    {COLUMNS.map(([key, label, cls]) => (
                      <SortTh key={key} col={key} className={cls} sort={sort} onSort={(k) => setSort((s) => nextSort(s, k))}>
                        {label}
                      </SortTh>
                    ))}
                    <th className="col-actions w-10">
                      <span className="sr-only">Aksi</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {g.rows.map((d) => (
                    <Fragment key={d.id}>
                      <DvrRow
                        d={d}
                        disks={storage[d.id] || []}
                        open={expanded.has(d.id)}
                        showLocation={g.flat}
                        onToggle={() => toggle(d.id)}
                        onSync={() => syncTime(d)}
                        onCheckRec={() => checkRec(d)}
                        menu={menuFor(d)}
                      />
                      {expanded.has(d.id) && (
                        <tr>
                          <td colSpan={COLUMNS.length + 2} className="bg-surface-2! p-0!">
                            <DvrCameras dvr={d} onSync={() => syncTime(d)} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </Panel>
          );
        })
      )}

      {!isLoading && filtered.length > 0 && (
        <Pagination page={page} pageCount={pageCount} pageSize={pageSize} total={filtered.length} onPage={setPage} onPageSize={setPageSize} />
      )}

      {formDvr && <DvrFormModal dvr={formDvr === 'new' ? null : formDvr} onClose={() => setFormDvr(null)} onSaved={refreshAll} />}
      {usersDvr && <DvrUsersModal dvr={usersDvr} onClose={() => setUsersDvr(null)} />}
      {ntpOpen && <BulkNtpModal regions={regions} onClose={() => setNtpOpen(false)} onDone={refreshAll} />}
      {importOpen && <ImportCsvModal onClose={() => setImportOpen(false)} onImported={refreshAll} />}
    </Page>
  );
}

/** Kolom data, urut sesuai tampilan; semua bisa diurutkan. */
// Tabel tidak di-scroll horizontal: kolom disembunyikan bertahap sesuai lebar layar.
// Isi kolom yang tersembunyi (alamat, protokol) dipindah ke kolom di sebelahnya.
const SHOW = {
  address: 'hidden lg:table-cell',
  protocol: 'hidden 2xl:table-cell',
  time: 'hidden sm:table-cell',
  hdd: 'hidden md:table-cell',
  recording: 'hidden sm:table-cell',
} as const;

const COLUMNS: Array<[ColKey, string, string?]> = [
  ['name', 'DVR'],
  ['address', 'Alamat', SHOW.address],
  ['protocol', 'Protokol', SHOW.protocol],
  ['cameras', 'Kamera'],
  ['status', 'Status'],
  ['time', 'Waktu', SHOW.time],
  ['hdd', 'HDD', SHOW.hdd],
  ['recording', 'Rekaman', SHOW.recording],
];

function SortTh({ col, sort, onSort, className, children }: { col: ColKey; sort: SortMode; onSort: (k: ColKey) => void; className?: string; children: string }) {
  const cur = parseCol(sort);
  const dir = cur?.key === col ? cur.dir : null;
  const Icon = dir === 'asc' ? ArrowUp : dir === 'desc' ? ArrowDown : ChevronsUpDown;
  return (
    <th className={className} aria-sort={dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : 'none'}>
      <button
        type="button"
        onClick={() => onSort(col)}
        title={`Urutkan berdasarkan ${children.toLowerCase()}`}
        className={cn('group inline-flex cursor-pointer items-center gap-1 uppercase hover:text-ink', dir && 'text-accent')}
      >
        {children}
        <Icon className={cn('size-3', !dir && 'opacity-40 group-hover:opacity-100')} />
      </button>
    </th>
  );
}

function DvrRow({
  d,
  disks,
  open,
  showLocation,
  onToggle,
  onSync,
  onCheckRec,
  menu,
}: {
  d: Dvr;
  disks: Disk[];
  open: boolean;
  showLocation: boolean;
  onToggle: () => void;
  onSync: () => void;
  onCheckRec: () => void;
  menu: MenuEntry[];
}) {
  const installed = d.installed_cameras || d.channel_count || 0;
  const online = d.online_cameras || 0;
  const camTone = installed && online === installed ? 'text-ok' : online === 0 ? 'text-bad' : 'text-warn';
  return (
    <tr className={cn(open && '[&>td]:bg-surface-2!')}>
      <td className="pr-0!">
        <button onClick={onToggle} className="grid size-6 cursor-pointer place-items-center rounded text-muted hover:bg-surface-3 hover:text-ink" title="Thumbnail kamera">
          <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} />
        </button>
      </td>
      <td className="min-w-32 cursor-pointer wrap-break-word" onClick={onToggle}>
        <div className="font-medium">{d.name}</div>
        {showLocation && <div className="mt-0.5 text-[11.5px] text-muted">{d.location || 'Tanpa lokasi'}</div>}
        {(d.model || d.serial_number) && (
          <div className="mt-0.5 max-w-60 truncate font-mono text-[10.5px] text-muted" title={`${d.model || ''} ${d.serial_number || ''}`}>
            {d.model}
            {d.model && d.serial_number && ' · '}
            {d.serial_number && `SN ${d.serial_number}`}
          </div>
        )}
        {d.notes && <div className="mt-1 max-w-65 text-[11.5px] text-warn">{d.notes}</div>}
        <div className="mt-1 flex flex-wrap items-center gap-1.5 lg:hidden">
          <span className="font-mono text-[11px] text-ink-2">
            {d.ip_address}:{d.port}
          </span>
          <ProtocolBadge protocol={d.protocol} />
        </div>
      </td>
      <td className={SHOW.address}>
        <div className="font-mono text-[12px] whitespace-nowrap text-ink-2">
          {d.ip_address}:{d.port}
        </div>
        <div className="mt-1 2xl:hidden">
          <ProtocolBadge protocol={d.protocol} />
        </div>
      </td>
      <td className={SHOW.protocol}>
        <ProtocolBadge protocol={d.protocol} />
      </td>
      <td className="whitespace-nowrap">
        <button onClick={onToggle} className="cursor-pointer font-mono text-[12.5px] tabular-nums hover:underline">
          <span className={camTone}>{online}</span>
          <span className="text-faint">/{installed}</span>
        </button>
        {!!d.installed_cameras && d.installed_cameras !== d.channel_count && <div className="font-mono text-[10px] text-faint">{d.channel_count}ch</div>}
      </td>
      <td>
        <StatusBadge status={d.status} />
        {d.status === 'offline' && d.last_error && (
          <div className="mt-0.5 max-w-45 truncate text-[10.5px] text-bad" title={d.last_error}>
            {d.last_error}
          </div>
        )}
      </td>
      <td className={SHOW.time}>
        <TimeSyncBadge diff={d.time_diff_seconds} deviceTime={d.device_time} onSync={onSync} />
      </td>
      <td className={SHOW.hdd}>
        <HddBars disks={disks} />
      </td>
      <td className={SHOW.recording}>
        <RecordingBadge dvr={d} onCheck={onCheckRec} />
      </td>
      <td className="col-actions w-10 text-right">
        <Menu
          items={menu}
          trigger={({ onClick, open: o }) => (
            <button onClick={onClick} className={cn('grid size-7 cursor-pointer place-items-center rounded-md border border-line text-muted hover:border-line-strong hover:text-ink', o && 'border-accent text-accent')} title="Aksi">
              <MoreHorizontal className="size-4" />
            </button>
          )}
        />
      </td>
    </tr>
  );
}

function DvrCameras({ dvr, onSync }: { dvr: Dvr; onSync: () => void }) {
  const toast = useFeedback().toast;
  const qc = useQueryClient();
  const { data: allCams, isLoading, error } = useQuery({ queryKey: qk.cameras(dvr.id), queryFn: () => api<Cam[]>(`/api/dvr/${dvr.id}/cameras`) });
  // Endpoint mengembalikan semua channel (form edit butuh semuanya); di sini hanya yang dicentang terpasang.
  const cams = allCams?.filter((c) => c.is_installed);
  const [busy, setBusy] = useState(false);

  const refreshAll = async () => {
    setBusy(true);
    toast('Mengambil snapshot semua kamera DVR, harap tunggu…');
    try {
      const res = await api<{ message: string }>(`/api/dvr/${dvr.id}/refresh-thumbnails`, { method: 'POST' });
      toast(res.message, 'success');
      qc.invalidateQueries({ queryKey: qk.cameras(dvr.id) });
    } catch (e) {
      toast(`Gagal refresh snapshot: ${(e as Error).message}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const info = (
    <dl className="mb-3 flex flex-wrap gap-x-6 gap-y-1 text-[12px]">
      {(
        [
          ['Serial number', dvr.serial_number],
          ['Model', dvr.model],
          ['Firmware', dvr.firmware_version],
          ['Error terakhir', dvr.last_error],
        ] as const
      ).map(([label, value]) => (
        <div key={label} className="flex gap-2">
          <dt className="text-muted">{label}</dt>
          <dd className="font-mono select-all">{value || '—'}</dd>
        </div>
      ))}
    </dl>
  );

  if (isLoading) return <Loading label="Memuat kamera…" />;
  if (error) return <Empty tone="bad">Gagal memuat kamera: {(error as Error).message}</Empty>;
  if (!cams?.length)
    return (
      <div className="px-4 py-4">
        {info}
        <Empty>Tidak ada kamera terdaftar pada DVR ini.</Empty>
      </div>
    );

  const on = cams.filter((c) => c.status === 'online').length;
  return (
    <div className="px-4 py-4">
      {info}
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <span className="text-[13px] font-medium">Kamera {dvr.name}</span>
        <Badge tone={on === cams.length ? 'ok' : 'warn'}>
          {on}/{cams.length} aktif
        </Badge>
        <span className="flex items-center gap-2 text-[12px] text-muted">
          Waktu DVR <TimeSyncBadge diff={dvr.time_diff_seconds} onSync={onSync} compact />
        </span>
        <Button size="xs" className="ml-auto" icon={<RefreshCw className="size-3" />} loading={busy} onClick={refreshAll}>
          Refresh semua snapshot
        </Button>
      </div>
      <CameraGrid>
        {cams.map((c) => (
          <CameraCard
            key={c.channel_no}
            cam={{
              dvrId: dvr.id,
              channelNo: c.channel_no,
              name: c.name,
              online: c.status === 'online',
              lastAt: c.last_thumbnail_at,
              thumbnailPath: c.thumbnail_path,
              dvrName: dvr.name,
              location: dvr.location,
              installed: !!c.is_installed,
              recStart: c.recording_start_at,
              recEnd: c.recording_end_at,
              recDays: c.retention_days,
              recCheckedAt: c.retention_checked_at,
            }}
          />
        ))}
      </CameraGrid>
    </div>
  );
}

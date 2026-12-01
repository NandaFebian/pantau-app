import { useDeferredValue, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Map as MapIcon, RefreshCw, Search, Server } from 'lucide-react';
import { Page } from '@/components/layout/AppShell';
import { Button, Empty, Loading, Panel, Segmented } from '@/components/ui/primitives';
import { CameraCard, CameraGrid } from '@/components/camera/CameraCard';
import { api } from '@/lib/api';
import { useRegions } from '@/lib/queries';
import { cn } from '@/lib/format';
import type { GalleryCamera } from '@/lib/types';

type StatusFilter = 'all' | 'online' | 'offline';

export function GalleryPage() {
  const { data: regions = [] } = useRegions();
  const [regionId, setRegionId] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [q, setQ] = useState('');
  const query = useDeferredValue(q.trim().toLowerCase());

  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ['gallery', status, regionId],
    queryFn: () => api<GalleryCamera[]>(`/api/dvr/all-cameras?status=${status}${regionId ? `&region_id=${regionId}` : ''}`),
  });

  // Filter teks dilakukan di client agar responsif saat mengetik
  const cams = useMemo(() => {
    if (!data) return [];
    if (!query) return data;
    return data.filter(
      (c) =>
        (c.name || '').toLowerCase().includes(query) ||
        (c.dvr_name || '').toLowerCase().includes(query) ||
        (c.dvr_ip || '').includes(query) ||
        (c.dvr_location || '').toLowerCase().includes(query) ||
        String(c.channel_no) === query,
    );
  }, [data, query]);

  const grouped = useMemo(() => {
    const regionsMap = new Map<string, { name: string; dvrs: Map<number, { name: string; ip: string; status: string | null; loc: string; cams: GalleryCamera[] }> }>();
    for (const c of cams) {
      const rKey = String(c.region_id || 0);
      if (!regionsMap.has(rKey)) regionsMap.set(rKey, { name: c.region_name || 'Wilayah lainnya', dvrs: new Map() });
      const r = regionsMap.get(rKey)!;
      if (!r.dvrs.has(c.dvr_id)) r.dvrs.set(c.dvr_id, { name: c.dvr_name || `DVR #${c.dvr_id}`, ip: c.dvr_ip || '', status: c.dvr_status, loc: c.dvr_location || c.location_name || '', cams: [] });
      r.dvrs.get(c.dvr_id)!.cams.push(c);
    }
    return [...regionsMap.values()];
  }, [cams]);

  return (
    <Page>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1 sm:max-w-[320px]">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" />
          <input className="field !pl-8" placeholder="Cari kamera, DVR, IP, lokasi…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <select className="field !w-auto" value={regionId} onChange={(e) => setRegionId(e.target.value)}>
          <option value="">Semua wilayah</option>
          {regions.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
        <Segmented
          value={status}
          onChange={setStatus}
          options={[
            { value: 'all', label: 'Semua' },
            { value: 'online', label: <><span className="led led-ok !size-1.5 !shadow-none" /> Online</> },
            { value: 'offline', label: <><span className="led led-bad !size-1.5 !shadow-none" /> Offline</> },
          ]}
        />
        <div className="ml-auto flex items-center gap-3">
          <span className="font-mono text-[12px] text-muted tabular-nums">{cams.length} kamera</span>
          <Button icon={<RefreshCw className={cn('size-3.5', isFetching && 'animate-spin')} />} onClick={() => refetch()}>
            Refresh
          </Button>
        </div>
      </div>

      {isLoading ? (
        <Loading label="Memuat galeri kamera…" />
      ) : error ? (
        <Panel>
          <Empty tone="bad">Gagal memuat galeri: {(error as Error).message}</Empty>
        </Panel>
      ) : !cams.length ? (
        <Panel>
          <Empty>Tidak ada kamera yang cocok dengan filter</Empty>
        </Panel>
      ) : (
        grouped.map((region) => {
          const total = [...region.dvrs.values()].reduce((s, d) => s + d.cams.length, 0);
          return (
            <section key={region.name} className="flex flex-col gap-3">
              {!regionId && (
                <div className="sticky top-0 z-10 -mx-4 flex items-center gap-3 border-b border-line bg-bg/90 px-4 py-2 backdrop-blur lg:-mx-6 lg:px-6">
                  <MapIcon className="size-4 text-accent" />
                  <h2 className="text-[14px] font-semibold tracking-tight">{region.name}</h2>
                  <span className="font-mono text-[11.5px] text-muted">
                    {total} kamera · {region.dvrs.size} DVR
                  </span>
                </div>
              )}
              {[...region.dvrs.entries()].map(([dvrId, d]) => (
                <Panel
                  key={dvrId}
                  className="[contain-intrinsic-size:auto_420px] [content-visibility:auto]"
                  title={
                    <span className="flex items-center gap-2">
                      <span className={cn('led', d.status === 'online' ? 'led-ok' : 'led-bad')} />
                      <Server className="size-3.5 text-muted" />
                      {d.name}
                    </span>
                  }
                  subtitle={
                    <span className="font-mono">
                      {d.ip}
                      {d.loc && <span className="font-sans"> · {d.loc}</span>}
                    </span>
                  }
                  actions={<span className="font-mono text-[11.5px] text-muted">{d.cams.length} kamera</span>}
                  bodyClassName="p-3"
                >
                  <CameraGrid>
                    {d.cams.map((c) => (
                      <CameraCard
                        key={c.channel_no}
                        showDvr
                        cam={{
                          dvrId: c.dvr_id,
                          channelNo: c.channel_no,
                          name: c.name,
                          online: c.status === 'online' && c.dvr_status === 'online',
                          lastAt: c.last_thumbnail_at,
                          thumbnailPath: c.thumbnail_path,
                          dvrName: c.dvr_name,
                          dvrIp: c.dvr_ip,
                          location: c.dvr_location || c.location_name,
                          timeDiff: c.dvr_time_diff_seconds,
                          deviceTime: c.dvr_device_time,
                          recStart: c.recording_start_at,
                          recEnd: c.recording_end_at,
                          recDays: c.retention_days,
                          recCheckedAt: c.retention_checked_at,
                        }}
                      />
                    ))}
                  </CameraGrid>
                </Panel>
              ))}
            </section>
          );
        })
      )}
    </Page>
  );
}

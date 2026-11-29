import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Save, Search } from 'lucide-react';
import { Page } from '@/components/layout/AppShell';
import { Button, Empty, Loading, Panel } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/feedback';
import { api } from '@/lib/api';
import { qk, useDvrs } from '@/lib/queries';
import { cn } from '@/lib/format';
import type { User } from '@/lib/types';

interface AccessRow {
  dvr_id: number | null;
  can_view?: number;
  can_playback?: number;
  can_ptz?: number;
}
interface Perm {
  access: boolean;
  view: boolean;
  playback: boolean;
  ptz: boolean;
}

export function AccessPage() {
  const toast = useToast();
  const { data: users = [] } = useQuery({ queryKey: qk.users, queryFn: () => api<User[]>('/api/users') });
  const { data: dvrs = [] } = useDvrs();
  const [userId, setUserId] = useState('');
  const [q, setQ] = useState('');
  const [perms, setPerms] = useState<Record<number, Perm>>({});
  const [initial, setInitial] = useState<Record<number, Perm>>({});
  const [saving, setSaving] = useState(false);

  const { data: accesses, isLoading } = useQuery({
    queryKey: ['access', userId],
    queryFn: () => api<AccessRow[]>(`/api/access/user/${userId}`),
    enabled: !!userId,
  });

  useEffect(() => {
    if (!accesses) return;
    const map: Record<number, Perm> = {};
    for (const d of dvrs) map[d.id] = { access: false, view: false, playback: false, ptz: false };
    for (const a of accesses) if (a.dvr_id) map[a.dvr_id] = { access: true, view: !!a.can_view, playback: !!a.can_playback, ptz: !!a.can_ptz };
    setPerms(map);
    setInitial(map);
  }, [accesses, dvrs]);

  const changed = useMemo(() => Object.keys(perms).filter((id) => JSON.stringify(perms[+id]) !== JSON.stringify(initial[+id])).map(Number), [perms, initial]);
  const list = useMemo(() => {
    const s = q.toLowerCase().trim();
    return s ? dvrs.filter((d) => `${d.name} ${d.ip_address} ${d.location || ''}`.toLowerCase().includes(s)) : dvrs;
  }, [dvrs, q]);

  const set = (id: number, k: keyof Perm, v: boolean) => setPerms((p) => ({ ...p, [id]: { ...p[id], [k]: v, ...(k !== 'access' && v ? { access: true } : {}) } }));

  const saveOne = async (id: number) => {
    const p = perms[id];
    if (!p.access) await api(`/api/access/user/${userId}/dvr/${id}`, { method: 'DELETE' });
    else await api('/api/access', { method: 'POST', body: { user_id: +userId, dvr_id: id, can_view: +p.view, can_playback: +p.playback, can_ptz: +p.ptz } });
  };

  // Simpan hanya baris yang berubah (UI lama mengirim ulang semua DVR)
  const saveAll = async () => {
    setSaving(true);
    let ok = 0;
    let fail = 0;
    for (const id of changed) {
      try {
        await saveOne(id);
        ok++;
      } catch {
        fail++;
      }
    }
    setInitial(perms);
    setSaving(false);
    toast(`${ok} perubahan disimpan${fail ? `, ${fail} gagal` : ''}`, fail ? 'error' : 'success');
  };

  return (
    <Page>
      <Panel
        title="Matriks hak akses DVR per user"
        subtitle="Centang DVR yang boleh diakses user. Superadmin selalu memiliki akses penuh."
        actions={
          <>
            <select className="field !w-auto min-w-[240px]" value={userId} onChange={(e) => setUserId(e.target.value)}>
              <option value="">— Pilih user —</option>
              {users
                .filter((u) => u.role !== 'superadmin')
                .map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.full_name} ({u.role})
                  </option>
                ))}
            </select>
            {userId && (
              <Button variant="primary" icon={<Save className="size-3.5" />} disabled={!changed.length} loading={saving} onClick={saveAll}>
                Simpan {changed.length ? `${changed.length} perubahan` : ''}
              </Button>
            )}
          </>
        }
      >
        {!userId ? (
          <Empty>Pilih user untuk melihat dan mengatur hak akses</Empty>
        ) : isLoading ? (
          <Loading />
        ) : (
          <>
            <div className="border-b border-line px-4 py-2.5">
              <div className="relative max-w-[320px]">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" />
                <input className="field !pl-8" placeholder="Filter DVR…" value={q} onChange={(e) => setQ(e.target.value)} />
              </div>
            </div>
            <div className="max-h-[calc(100vh-260px)] overflow-auto">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>DVR</th>
                    <th>Lokasi</th>
                    {(['access', 'view', 'playback', 'ptz'] as const).map((k) => (
                      <th key={k} className="!text-center">
                        {{ access: 'Akses', view: 'Live', playback: 'Playback', ptz: 'PTZ' }[k]}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {list.map((d) => {
                    const p = perms[d.id];
                    if (!p) return null;
                    const dirty = changed.includes(d.id);
                    return (
                      <tr key={d.id} className={cn(dirty && '[&>td]:!bg-accent-soft')}>
                        <td>
                          <div className="font-medium">{d.name}</div>
                          <div className="font-mono text-[11px] text-muted">{d.ip_address}</div>
                        </td>
                        <td className="text-[12px] text-muted">{d.location || '-'}</td>
                        {(['access', 'view', 'playback', 'ptz'] as const).map((k) => (
                          <td key={k} className="text-center">
                            <input
                              type="checkbox"
                              className="size-4 cursor-pointer accent-[var(--accent)]"
                              checked={p[k]}
                              disabled={k !== 'access' && !p.access}
                              onChange={(e) => set(d.id, k, e.target.checked)}
                            />
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Panel>
    </Page>
  );
}

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, Minus, Pencil, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { Page } from '@/components/layout/AppShell';
import { Badge, Button, Empty, Field, Loading, Panel } from '@/components/ui/primitives';
import { Modal } from '@/components/ui/Modal';
import { useFeedback } from '@/components/ui/feedback';
import { useAuth } from '@/auth/AuthContext';
import { api } from '@/lib/api';
import { qk, useRoles } from '@/lib/queries';
import type { Role } from '@/lib/types';

const SCOPES = ['all', 'Lombok', 'Makassar', 'Bali'] as const;

function scopeOf(r: Role): string {
  if (r.access_all_locations_default) return 'all';
  for (const s of ['Lombok', 'Makassar', 'Bali']) if (r.region_names?.some((n) => n.toLowerCase() === s.toLowerCase())) return s;
  if (r.location_scope && (SCOPES as readonly string[]).includes(r.location_scope)) return r.location_scope;
  return 'all';
}

function ScopeBadge({ r }: { r: Role }) {
  if (r.access_all_locations_default) return <Badge tone="accent">Semua lokasi</Badge>;
  if (r.region_names?.length) return <Badge tone="ok">{r.region_names.join(', ')}</Badge>;
  if (r.location_scope && r.location_scope !== 'all' && r.location_scope !== 'none') return <Badge tone="ok">{r.location_scope}</Badge>;
  return <span className="text-muted">–</span>;
}

const Yes = ({ v }: { v?: number | boolean }) => (v ? <Check className="size-4 text-ok" /> : <Minus className="size-4 text-faint" />);

export function RolesPage() {
  const { isAdminRole } = useAuth();
  const { toast, confirm } = useFeedback();
  const qc = useQueryClient();
  const { data: roles, isLoading } = useRoles();
  const [form, setForm] = useState<Role | 'new' | null>(null);

  const remove = async (r: Role) => {
    if (!(await confirm({ title: `Hapus role "${r.name}"?`, message: 'User yang masih memakai role ini harus dipindahkan dulu.', danger: true, confirmLabel: 'Hapus role' }))) return;
    try {
      await api(`/api/roles/${r.id}`, { method: 'DELETE' });
      toast('Role dihapus', 'success');
      qc.invalidateQueries({ queryKey: qk.roles });
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };

  return (
    <Page>
      <Panel
        title="Role & izin"
        subtitle="Menghapus DVR tetap hanya bisa dilakukan superadmin, terlepas dari izin role."
        actions={
          isAdminRole && (
            <Button variant="primary" icon={<Plus className="size-3.5" />} onClick={() => setForm('new')}>
              Tambah role
            </Button>
          )
        }
      >
        {isLoading ? (
          <Loading />
        ) : !roles?.length ? (
          <Empty>Belum ada role</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Role</th>
                  <th>Deskripsi</th>
                  <th className="text-center!">Kelola DVR</th>
                  <th className="text-center!">Kelola user</th>
                  <th className="text-center!">Kelola lokasi</th>
                  <th>Akses lokasi</th>
                  <th className="col-actions"><span className="sr-only">Aksi</span></th>
                </tr>
              </thead>
              <tbody>
                {roles.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <div className="flex items-center gap-2 font-medium">
                        {r.name}
                        {!!r.is_system && <Badge>Sistem</Badge>}
                      </div>
                      <div className="font-mono text-[11px] text-muted">{r.key}</div>
                    </td>
                    <td className="max-w-80 text-[12.5px] text-ink-2">{r.description || '–'}</td>
                    <td>
                      <div className="flex justify-center">
                        <Yes v={r.can_manage_dvr} />
                      </div>
                    </td>
                    <td>
                      <div className="flex justify-center">
                        <Yes v={r.can_manage_users} />
                      </div>
                    </td>
                    <td>
                      <div className="flex justify-center">
                        <Yes v={r.can_manage_locations} />
                      </div>
                    </td>
                    <td>
                      <ScopeBadge r={r} />
                    </td>
                    <td className="col-actions">
                      {isAdminRole && (
                        <div className="flex justify-end gap-1">
                          {!r.is_system && (
                            <Button size="xs" variant="ghost" icon={<Pencil className="size-3" />} onClick={() => setForm(r)}>
                              Edit
                            </Button>
                          )}
                          {r.key !== 'superadmin' && (
                            <Button size="xs" variant="danger" icon={<Trash2 className="size-3" />} onClick={() => remove(r)}>
                              Hapus
                            </Button>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      {form && <RoleFormModal role={form === 'new' ? null : form} onClose={() => setForm(null)} />}
    </Page>
  );
}

function RoleFormModal({ role, onClose }: { role: Role | null; onClose: () => void }) {
  const { toast } = useFeedback();
  const qc = useQueryClient();
  const [f, setF] = useState({
    key: role?.key || '',
    name: role?.name || '',
    description: role?.description || '',
    dvr: !!role?.can_manage_dvr,
    users: !!role?.can_manage_users,
    locations: !!role?.can_manage_locations,
    scope: role ? scopeOf(role) : 'all',
  });
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (!f.name.trim()) return toast('Nama role wajib diisi', 'error');
    if (!role && !f.key.trim()) return toast('Key role wajib diisi', 'error');
    const body = {
      key: f.key.trim().toLowerCase(),
      name: f.name.trim(),
      description: f.description.trim(),
      can_manage_dvr: f.dvr,
      can_manage_users: f.users,
      can_manage_locations: f.locations,
      access_all_locations_default: f.scope === 'all',
      location_scope: f.scope,
    };
    setBusy(true);
    try {
      if (role) await api(`/api/roles/${role.id}`, { method: 'PUT', body });
      else await api('/api/roles', { method: 'POST', body });
      toast(role ? 'Role diperbarui' : 'Role dibuat', 'success');
      qc.invalidateQueries({ queryKey: qk.roles });
      onClose();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const perm = (k: 'dvr' | 'users' | 'locations', label: string, hint: string) => (
    <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-line bg-surface-2 px-3 py-2.5 hover:border-line-strong">
      <input type="checkbox" className="mt-0.5 size-4 accent-[var(--accent)]" checked={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.checked })} />
      <span>
        <span className="block text-[13px] font-medium">{label}</span>
        <span className="block text-[11.5px] text-muted">{hint}</span>
      </span>
    </label>
  );

  return (
    <Modal
      open
      onClose={onClose}
      icon={<ShieldCheck className="size-4" />}
      title={role ? `Edit role — ${role.name}` : 'Tambah role baru'}
      footer={
        <>
          <Button onClick={onClose}>Batal</Button>
          <Button variant="primary" loading={busy} onClick={save}>
            Simpan role
          </Button>
        </>
      }
    >
      <div className="grid gap-3.5 sm:grid-cols-2">
        <Field label="Key role *" hint="Huruf kecil/angka/underscore, tidak bisa diubah setelah dibuat">
          <input className="field font-mono" disabled={!!role} value={f.key} onChange={(e) => setF({ ...f, key: e.target.value })} placeholder="support_lombok" />
        </Field>
        <Field label="Nama role *">
          <input autoFocus className="field" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Support Lombok" />
        </Field>
        <Field label="Deskripsi" className="sm:col-span-2">
          <input className="field" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="Tim support wilayah Lombok, bisa kelola DVR tapi tidak kelola user" />
        </Field>
      </div>
      <div className="mt-4 mb-1.5 text-[12px] font-medium text-ink-2">Izin</div>
      <div className="grid gap-2">
        {perm('dvr', 'Kelola DVR', 'Tambah, edit, ping, sinkron waktu')}
        {perm('users', 'Kelola user', 'Tambah, edit, atur role & hak akses')}
        {perm('locations', 'Kelola lokasi', 'Region / area / lokasi')}
      </div>
      <Field label="Akses lokasi default" className="mt-4" hint="Wilayah DVR yang bisa dilihat oleh role ini">
        <select className="field" value={f.scope} onChange={(e) => setF({ ...f, scope: e.target.value })}>
          <option value="all">Semua lokasi</option>
          <option value="Lombok">Lombok</option>
          <option value="Makassar">Makassar</option>
          <option value="Bali">Bali</option>
        </select>
      </Field>
    </Modal>
  );
}

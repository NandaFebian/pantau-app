import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, CheckCircle2, KeyRound, Pencil, Plus, UserPlus } from 'lucide-react';
import { Page } from '@/components/layout/AppShell';
import { Badge, Button, Empty, Field, Loading, Panel } from '@/components/ui/primitives';
import { Modal } from '@/components/ui/Modal';
import { useFeedback } from '@/components/ui/feedback';
import { useAuth } from '@/auth/AuthContext';
import { api } from '@/lib/api';
import { qk, useRoles } from '@/lib/queries';
import { initials } from '@/lib/format';
import type { User } from '@/lib/types';

const ROLE_TONE: Record<string, 'accent' | 'warn' | 'ok' | 'neutral'> = { superadmin: 'accent', admin: 'warn', operator: 'ok', viewer: 'neutral' };

export function UsersPage() {
  const { toast, confirm } = useFeedback();
  const qc = useQueryClient();
  const { data: users, isLoading } = useQuery({ queryKey: qk.users, queryFn: () => api<User[]>('/api/users') });
  const [form, setForm] = useState<User | 'new' | null>(null);
  const [reset, setReset] = useState<User | null>(null);

  const toggleActive = async (u: User) => {
    const activate = !u.is_active;
    if (!(await confirm({ title: `${activate ? 'Aktifkan' : 'Nonaktifkan'} user "${u.full_name}"?`, danger: !activate, confirmLabel: activate ? 'Aktifkan' : 'Nonaktifkan' }))) return;
    try {
      await api(`/api/users/${u.id}`, { method: 'PUT', body: { is_active: activate ? 1 : 0 } });
      toast(activate ? 'User diaktifkan' : 'User dinonaktifkan', 'success');
      qc.invalidateQueries({ queryKey: qk.users });
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };

  return (
    <Page>
      <Panel
        title="Akun dashboard"
        count={users ? `${users.length} user` : undefined}
        countTone="neutral"
        actions={
          <Button variant="primary" icon={<Plus className="size-3.5" />} onClick={() => setForm('new')}>
            Tambah user
          </Button>
        }
      >
        {isLoading ? (
          <Loading />
        ) : !users?.length ? (
          <Empty>Belum ada user</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Nama</th>
                  <th>Username</th>
                  <th>Role</th>
                  <th>Status</th>
                  <th>Login terakhir</th>
                  <th className="col-actions"><span className="sr-only">Aksi</span></th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id} className={u.is_active ? '' : 'opacity-60'}>
                    <td>
                      <div className="flex items-center gap-3">
                        <div className="grid size-8 shrink-0 place-items-center rounded-full bg-surface-3 font-mono text-[11px] font-semibold text-ink-2">{initials(u.full_name)}</div>
                        <div>
                          <div className="font-medium">{u.full_name}</div>
                          <div className="text-[11.5px] text-muted">{u.email || '–'}</div>
                        </div>
                      </div>
                    </td>
                    <td className="font-mono text-[12.5px]">{u.username}</td>
                    <td>
                      <Badge tone={ROLE_TONE[u.role] || 'neutral'}>{u.role}</Badge>
                    </td>
                    <td>{u.is_active ? <Badge tone="ok">Aktif</Badge> : <Badge tone="bad">Nonaktif</Badge>}</td>
                    <td className="font-mono text-[11.5px] text-muted">{u.last_login || 'Belum pernah'}</td>
                    <td className="col-actions">
                      <div className="flex justify-end gap-1">
                        <Button size="xs" variant="ghost" icon={<Pencil className="size-3" />} onClick={() => setForm(u)}>
                          Edit
                        </Button>
                        <Button size="xs" variant="ghost" icon={<KeyRound className="size-3" />} onClick={() => setReset(u)}>
                          Reset
                        </Button>
                        {u.role !== 'superadmin' && (
                          <Button
                            size="xs"
                            variant={u.is_active ? 'danger' : 'secondary'}
                            icon={u.is_active ? <Ban className="size-3" /> : <CheckCircle2 className="size-3" />}
                            onClick={() => toggleActive(u)}
                          >
                            {u.is_active ? 'Nonaktifkan' : 'Aktifkan'}
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      {form && <UserFormModal user={form === 'new' ? null : form} onClose={() => setForm(null)} />}
      {reset && <ResetPasswordModal user={reset} onClose={() => setReset(null)} />}
    </Page>
  );
}

function UserFormModal({ user, onClose }: { user: User | null; onClose: () => void }) {
  const { toast } = useFeedback();
  const qc = useQueryClient();
  const { isSuperadmin } = useAuth();
  const { data: roles = [] } = useRoles();
  const [f, setF] = useState({ full_name: user?.full_name || '', username: user?.username || '', email: user?.email || '', password: '', role: user?.role || 'viewer' });
  const [busy, setBusy] = useState(false);
  const roleOpts = roles.filter((r) => r.key !== 'superadmin' || isSuperadmin);
  const roleDesc = roles.find((r) => r.key === f.role)?.description;

  const save = async () => {
    if (!f.full_name.trim() || !f.username.trim()) return toast('Nama dan username wajib diisi', 'error');
    if (!user && !f.password) return toast('Password wajib diisi', 'error');
    setBusy(true);
    try {
      const body = { ...f, full_name: f.full_name.trim(), username: f.username.trim(), email: f.email.trim() };
      if (user) await api(`/api/users/${user.id}`, { method: 'PUT', body });
      else await api('/api/users', { method: 'POST', body });
      toast(user ? 'User diperbarui' : 'User dibuat', 'success');
      qc.invalidateQueries({ queryKey: qk.users });
      onClose();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      icon={<UserPlus className="size-4" />}
      title={user ? `Edit user — ${user.full_name}` : 'Tambah user baru'}
      footer={
        <>
          <Button onClick={onClose}>Batal</Button>
          <Button variant="primary" loading={busy} onClick={save}>
            Simpan user
          </Button>
        </>
      }
    >
      <div className="grid gap-3.5 sm:grid-cols-2">
        <Field label="Nama lengkap *">
          <input autoFocus className="field" value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} placeholder="Budi Santoso" />
        </Field>
        <Field label="Username *">
          <input className="field font-mono" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} placeholder="budi.santoso" autoComplete="off" />
        </Field>
        <Field label="Email" className="sm:col-span-2">
          <input className="field" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} placeholder="budi@perusahaan.com" />
        </Field>
        {!user && (
          <Field label="Password *">
            <input className="field" type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} placeholder="Min 6 karakter" autoComplete="new-password" />
          </Field>
        )}
        <Field label="Role" className={user ? 'sm:col-span-2' : ''}>
          <select className="field" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>
            {roleOpts.map((r) => (
              <option key={r.key} value={r.key}>
                {r.name}
                {r.is_system ? '' : ' (custom)'}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {roleDesc && <div className="mt-3 rounded-lg bg-surface-2 px-3 py-2 text-[12px] text-muted">{roleDesc}</div>}
    </Modal>
  );
}

function ResetPasswordModal({ user, onClose }: { user: User; onClose: () => void }) {
  const { toast } = useFeedback();
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (pw.length < 6) return toast('Password minimal 6 karakter', 'error');
    setBusy(true);
    try {
      await api(`/api/users/${user.id}/reset-password`, { method: 'POST', body: { new_password: pw } });
      toast('Password berhasil direset', 'success');
      onClose();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      width="sm"
      icon={<KeyRound className="size-4" />}
      title="Reset password"
      footer={
        <>
          <Button onClick={onClose}>Batal</Button>
          <Button variant="danger" loading={busy} onClick={save}>
            Reset password
          </Button>
        </>
      }
    >
      <p className="mb-3 text-[13px] text-muted">
        Password baru untuk <b className="text-ink">{user.full_name}</b>
      </p>
      <Field label="Password baru">
        <input autoFocus className="field" type="password" value={pw} onChange={(e) => setPw(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} placeholder="Min 6 karakter" autoComplete="new-password" />
      </Field>
    </Modal>
  );
}

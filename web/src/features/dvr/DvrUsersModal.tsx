import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2, TriangleAlert, UserCog } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { Badge, Button, Callout, Empty, Field, Loading } from '@/components/ui/primitives';
import { useFeedback } from '@/components/ui/feedback';
import { api } from '@/lib/api';
import type { Dvr } from '@/lib/types';

interface DvrUser {
  id: string;
  userName: string;
  userLevel: string;
}

/** Akun login LANGSUNG di perangkat DVR fisik (bukan user dashboard). */
export function DvrUsersModal({ dvr, onClose }: { dvr: Dvr; onClose: () => void }) {
  const { toast, confirm } = useFeedback();
  const qc = useQueryClient();
  const key = ['dvr-users', dvr.id];
  const { data: users, isLoading, error } = useQuery({ queryKey: key, queryFn: () => api<DvrUser[]>(`/api/dvr/${dvr.id}/dvr-users`), retry: false });

  const [userName, setUserName] = useState('');
  const [password, setPassword] = useState('');
  const [userLevel, setUserLevel] = useState('Operator');
  const [busy, setBusy] = useState(false);

  const add = async () => {
    if (!userName.trim() || !password) return toast('Username dan password wajib diisi', 'error');
    if (password.length < 8) return toast('Password DVR minimal 8 karakter', 'error');
    if (!(await confirm({ title: 'Tambah user ke DVR?', message: `User "${userName}" (${userLevel}) akan ditambahkan langsung ke perangkat DVR. Aksi ini permanen di perangkat fisik.` }))) return;
    setBusy(true);
    try {
      await api(`/api/dvr/${dvr.id}/dvr-users`, { method: 'POST', body: { userName: userName.trim(), password, userLevel } });
      toast(`User "${userName}" ditambahkan ke DVR`, 'success');
      setUserName('');
      setPassword('');
      qc.invalidateQueries({ queryKey: key });
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (u: DvrUser) => {
    if (!(await confirm({ title: `Hapus user "${u.userName}"?`, message: 'User akan dihapus langsung dari perangkat DVR. Aksi ini permanen.', danger: true, confirmLabel: 'Hapus' }))) return;
    try {
      await api(`/api/dvr/${dvr.id}/dvr-users/${u.id}`, { method: 'DELETE' });
      toast(`User "${u.userName}" dihapus dari DVR`, 'success');
      qc.invalidateQueries({ queryKey: key });
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };

  return (
    <Modal open onClose={onClose} icon={<UserCog className="size-4" />} title={`User login DVR — ${dvr.name}`} footer={<Button onClick={onClose}>Tutup</Button>}>
      <Callout tone="warn" icon={<TriangleAlert className="size-3.5" />}>
        Ini akun login <b>langsung ke DVR fisik</b>, bukan user dashboard. Menambah/menghapus di sini mengubah konfigurasi asli DVR secara permanen.
      </Callout>

      <div className="mt-4 overflow-hidden rounded-lg border border-line">
        {isLoading ? (
          <Loading label="Memuat user dari DVR…" />
        ) : error ? (
          <Empty tone="bad">Gagal memuat: {(error as Error).message}</Empty>
        ) : !users?.length ? (
          <Empty>Tidak ada user ditemukan, atau DVR tidak mengembalikan daftar user.</Empty>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th>Username</th>
                <th>Level</th>
                <th className="col-actions"><span className="sr-only">Aksi</span></th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td className="font-mono text-[12.5px]">{u.userName || '-'}</td>
                  <td>
                    <Badge tone="accent">{u.userLevel || '-'}</Badge>
                  </td>
                  <td className="col-actions text-right">
                    {u.userLevel !== 'Administrator' ? (
                      <Button size="xs" variant="danger" icon={<Trash2 className="size-3" />} onClick={() => remove(u)}>
                        Hapus
                      </Button>
                    ) : (
                      <span className="text-[11.5px] text-muted">Tidak bisa dihapus</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="mt-5 border-t border-line pt-4">
        <div className="mb-3 text-[13px] font-medium">Tambah user baru ke DVR</div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Username">
            <input className="field" value={userName} onChange={(e) => setUserName(e.target.value)} placeholder="operator1" autoComplete="off" />
          </Field>
          <Field label="Level akses">
            <select className="field" value={userLevel} onChange={(e) => setUserLevel(e.target.value)}>
              <option value="Operator">Operator</option>
              <option value="Viewer">Viewer (lihat saja)</option>
              <option value="Administrator">Administrator</option>
            </select>
          </Field>
          <Field label="Password (min 8)">
            <input className="field" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
          </Field>
        </div>
        <Button variant="primary" className="mt-3" loading={busy} onClick={add}>
          Tambah ke DVR
        </Button>
      </div>
    </Modal>
  );
}

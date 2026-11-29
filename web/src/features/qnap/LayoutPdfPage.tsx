import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Download, ExternalLink, FileText, Folder, FolderPlus, HardDrive, RefreshCw, Trash2, Upload } from 'lucide-react';
import { Button, Empty, Loading } from '@/components/ui/primitives';
import { useFeedback } from '@/components/ui/feedback';
import { useAuth } from '@/auth/AuthContext';
import { api, authUrl, getToken } from '@/lib/api';
import { cn, formatBytes } from '@/lib/format';
import type { QnapEntry } from '@/lib/types';

export function LayoutPdfPage() {
  const { perms } = useAuth();
  const { toast, confirm, prompt } = useFeedback();
  const qc = useQueryClient();
  const canManage = !!perms?.canManageDvr;
  const uploadRef = useRef<HTMLInputElement>(null);

  const [share, setShare] = useState('');
  const [path, setPath] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  const shares = useQuery({ queryKey: ['qnap-shares'], queryFn: () => api<{ shares: Array<{ name: string; comment?: string }> }>('/api/qnap/shares'), staleTime: 5 * 60_000 });
  useEffect(() => {
    if (!share && shares.data?.shares?.length) setShare(shares.data.shares[0].name);
  }, [shares.data, share]);

  const filesKey = ['qnap-files', share, path];
  const files = useQuery({
    queryKey: filesKey,
    queryFn: () => api<{ folders: QnapEntry[]; files: QnapEntry[] }>(`/api/qnap/files?share=${encodeURIComponent(share)}&path=${encodeURIComponent(path)}`),
    enabled: !!share,
  });
  const reload = () => qc.invalidateQueries({ queryKey: ['qnap-files', share, path] });

  const open = (p: string) => {
    setPath(p);
    setSelected(null);
  };

  const fileUrl = (name: string, download = false) => authUrl('/api/qnap/view', { share, path, filename: name, download: download ? '1' : undefined });

  const newFolder = async () => {
    const name = await prompt({ title: 'Folder baru', label: 'Nama folder', placeholder: 'mis. Toko Kuta' });
    if (!name) return;
    try {
      await api('/api/qnap/folder', { method: 'POST', body: { share, path, name } });
      toast(`Folder "${name}" dibuat`, 'success');
      reload();
    } catch (e) {
      toast(`Gagal membuat folder: ${(e as Error).message}`, 'error');
    }
  };

  const upload = async (file?: File) => {
    if (!file) return;
    if (!/\.pdf$/i.test(file.name)) return toast('Hanya file PDF (.pdf) yang diperbolehkan', 'error');
    setUploading(true);
    try {
      const url = `/api/qnap/upload?share=${encodeURIComponent(share)}&path=${encodeURIComponent(path)}&filename=${encodeURIComponent(file.name)}`;
      const resp = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${getToken()}`, 'Content-Type': 'application/pdf' }, body: file });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.error || 'Upload gagal');
      toast(data.message || 'Upload berhasil', 'success');
      await reload();
      setSelected(file.name);
    } catch (e) {
      toast(`Gagal upload PDF: ${(e as Error).message}`, 'error');
    } finally {
      setUploading(false);
      if (uploadRef.current) uploadRef.current.value = '';
    }
  };

  const remove = async (name: string) => {
    if (!(await confirm({ title: `Hapus "${name}"?`, message: 'File akan dihapus dari QNAP.', danger: true, confirmLabel: 'Hapus file' }))) return;
    try {
      await api(`/api/qnap/file?share=${encodeURIComponent(share)}&path=${encodeURIComponent(path)}&filename=${encodeURIComponent(name)}`, { method: 'DELETE' });
      toast(`File "${name}" dihapus`, 'success');
      if (selected === name) setSelected(null);
      reload();
    } catch (e) {
      toast(`Gagal menghapus file: ${(e as Error).message}`, 'error');
    }
  };

  const crumbs = path ? path.split('/').filter(Boolean) : [];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface px-4 py-2.5 lg:px-6">
        <HardDrive className="size-4 text-muted" />
        <span className="font-mono text-[11.5px] text-muted">QNAP · LAYOUT STORE</span>
        <select className="field !w-auto min-w-[180px]" value={share} onChange={(e) => (setShare(e.target.value), open(''))} disabled={!shares.data?.shares?.length}>
          {shares.isLoading && <option>Memuat share…</option>}
          {shares.error && <option>Gagal koneksi QNAP</option>}
          {shares.data?.shares?.map((s) => (
            <option key={s.name} value={s.name}>
              {s.name}
              {s.comment ? ` (${s.comment})` : ''}
            </option>
          ))}
        </select>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button icon={<RefreshCw className={cn('size-3.5', files.isFetching && 'animate-spin')} />} onClick={reload} disabled={!share}>
            Refresh
          </Button>
          {canManage && (
            <>
              <Button icon={<FolderPlus className="size-3.5" />} onClick={newFolder} disabled={!share}>
                Folder baru
              </Button>
              <input ref={uploadRef} type="file" accept="application/pdf,.pdf" className="hidden" onChange={(e) => upload(e.target.files?.[0])} />
              <Button variant="primary" icon={<Upload className="size-3.5" />} loading={uploading} onClick={() => uploadRef.current?.click()} disabled={!share}>
                Upload PDF
              </Button>
            </>
          )}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {/* Browser file */}
        <div className="flex min-h-[260px] flex-col border-line md:w-[360px] md:shrink-0 md:border-r">
          <nav className="flex flex-wrap items-center gap-0.5 border-b border-line px-3 py-2 text-[12px]">
            <button className="cursor-pointer rounded px-1.5 py-0.5 font-medium hover:bg-surface-2" onClick={() => open('')}>
              {share || 'Root'}
            </button>
            {crumbs.map((c, i) => (
              <span key={i} className="flex items-center">
                <ChevronRight className="size-3 text-faint" />
                <button className="cursor-pointer rounded px-1.5 py-0.5 hover:bg-surface-2" onClick={() => open(crumbs.slice(0, i + 1).join('/'))}>
                  {c}
                </button>
              </span>
            ))}
          </nav>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {shares.error ? (
              <Empty tone="bad">Gagal terhubung ke QNAP: {(shares.error as Error).message}</Empty>
            ) : shares.data && !shares.data.shares?.length ? (
              <Empty>Tidak ada shared folder ditemukan di QNAP.</Empty>
            ) : files.isLoading || shares.isLoading ? (
              <Loading label="Memuat isi folder…" />
            ) : files.error ? (
              <Empty tone="bad">{(files.error as Error).message}</Empty>
            ) : !files.data?.folders.length && !files.data?.files.length ? (
              <Empty>Folder kosong.</Empty>
            ) : (
              <ul className="py-1">
                {files.data!.folders.map((f) => (
                  <li key={`d-${f.name}`}>
                    <button onClick={() => open(path ? `${path}/${f.name}` : f.name)} className="flex w-full cursor-pointer items-center gap-2.5 px-3 py-2 text-left hover:bg-surface-2">
                      <Folder className="size-4 shrink-0 text-warn" />
                      <span className="truncate text-[13px] font-medium">{f.name}</span>
                      <ChevronRight className="ml-auto size-3.5 text-faint" />
                    </button>
                  </li>
                ))}
                {files.data!.files.map((f) => (
                  <li key={`f-${f.name}`} className={cn('group flex items-center gap-1 pr-2', selected === f.name && 'bg-accent-soft')}>
                    <button onClick={() => setSelected(f.name)} className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 px-3 py-2 text-left">
                      <FileText className={cn('size-4 shrink-0', selected === f.name ? 'text-accent' : 'text-bad')} />
                      <span className="min-w-0">
                        <span className="block truncate text-[13px]">{f.name}</span>
                        <span className="block font-mono text-[10.5px] text-muted">
                          {formatBytes(f.size)} · {f.modifiedAt || ''}
                        </span>
                      </span>
                    </button>
                    {canManage && (
                      <button onClick={() => remove(f.name)} title="Hapus PDF" className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-md text-muted opacity-0 group-hover:opacity-100 hover:bg-bad-soft hover:text-bad">
                        <Trash2 className="size-3.5" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* Pembaca PDF */}
        <div className="flex min-h-[520px] min-w-0 flex-1 flex-col bg-feed">
          <div className="flex items-center gap-2 border-b border-line bg-surface px-4 py-2">
            <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{selected || <span className="text-muted">Pilih file PDF untuk membaca layout CCTV</span>}</span>
            {selected && (
              <>
                <Button size="xs" icon={<ExternalLink className="size-3" />} onClick={() => window.open(fileUrl(selected), '_blank')}>
                  Tab baru
                </Button>
                <a href={fileUrl(selected, true)} className="inline-flex h-6 items-center gap-1 rounded-md border border-line bg-surface-2 px-2 text-[11.5px] hover:border-line-strong">
                  <Download className="size-3" /> Download
                </a>
              </>
            )}
          </div>
          {selected ? (
            <iframe key={`${share}/${path}/${selected}`} title={selected} src={fileUrl(selected)} className="w-full flex-1 border-0 bg-white" />
          ) : (
            <div className="grid flex-1 place-items-center p-6 text-center text-[13px] text-white/40">
              <div className="flex flex-col items-center gap-3">
                <FileText className="size-10" strokeWidth={1.2} />
                Klik salah satu file PDF di sebelah kiri untuk membacanya di sini.
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

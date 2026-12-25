import { createContext, useContext, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Camera, ExternalLink, Loader2, Pencil, RefreshCw } from 'lucide-react';
import { api, authUrl, thumbnailUrl } from '@/lib/api';
import { useAuth } from '@/auth/AuthContext';
import { Modal } from '@/components/ui/Modal';
import { Button, Field, StatusBadge } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/feedback';
import { camKey, patchCam, refreshSnapshot, useCamOverride } from './cameraStore';
import type { CamInfo } from './CameraCard';

interface Ctx {
  openPreview: (c: CamInfo) => void;
  openEdit: (c: CamInfo) => void;
  canEdit: boolean;
}
const DialogsCtx = createContext<Ctx | null>(null);

export function CameraDialogsProvider({ children }: { children: ReactNode }) {
  const { canEditCamera } = useAuth();
  const [preview, setPreview] = useState<CamInfo | null>(null);
  const [edit, setEdit] = useState<CamInfo | null>(null);

  return (
    <DialogsCtx.Provider value={{ openPreview: setPreview, openEdit: setEdit, canEdit: canEditCamera }}>
      {children}
      {preview && <PreviewModal cam={preview} onClose={() => setPreview(null)} onEdit={canEditCamera ? () => setEdit(preview) : undefined} />}
      {edit && <EditNameModal cam={edit} onClose={() => setEdit(null)} />}
    </DialogsCtx.Provider>
  );
}

export function useCameraDialogs() {
  const c = useContext(DialogsCtx);
  if (!c) throw new Error('useCameraDialogs harus di dalam CameraDialogsProvider');
  return c;
}

function PreviewModal({ cam, onClose, onEdit }: { cam: CamInfo; onClose: () => void; onEdit?: () => void }) {
  const toast = useToast();
  const ov = useCamOverride(camKey(cam.dvrId, cam.channelNo));
  const [bust] = useState(() => Date.now());
  const src = ov?.src ? authUrl(ov.src) : thumbnailUrl(cam.dvrId, cam.channelNo, bust);
  const name = ov?.name ?? cam.name;

  const refresh = async () => {
    try {
      await refreshSnapshot(cam.dvrId, cam.channelNo);
      toast('Snapshot kamera diperbarui', 'success');
    } catch (e) {
      toast(`Gagal mengambil snapshot: ${(e as Error).message}`, 'error');
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      width="lg"
      icon={<Camera className="size-4" />}
      title={
        <>
          {name} <span className="font-mono text-[12px] font-normal text-muted">· CH {cam.channelNo}</span>
        </>
      }
      footer={
        <>
          <Button icon={<ExternalLink className="size-3.5" />} onClick={() => window.open(thumbnailUrl(cam.dvrId, cam.channelNo, Date.now()), '_blank')} className="mr-auto">
            Buka gambar penuh
          </Button>
          {onEdit && (
            <Button icon={<Pencil className="size-3.5" />} onClick={onEdit}>
              Edit nama
            </Button>
          )}
          <Button variant="primary" icon={<RefreshCw className="size-3.5" />} loading={ov?.loading} onClick={refresh}>
            Ambil snapshot baru
          </Button>
        </>
      }
    >
      <div className="viewfinder feed-noise relative aspect-video overflow-hidden rounded-lg">
        <img src={src} alt={name} className="absolute inset-0 size-full object-contain" />
        {ov?.loading && (
          <div className="absolute inset-0 z-3 flex items-center justify-center gap-2 bg-black/55 text-[13px] text-white">
            <Loader2 className="size-4 animate-spin" /> Mengambil snapshot terbaru…
          </div>
        )}
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 text-[13px] sm:grid-cols-4">
        <Meta label="DVR" value={cam.dvrName || `DVR #${cam.dvrId}`} />
        <Meta label="Lokasi" value={cam.location || '-'} />
        <Meta label="Status" value={<StatusBadge status={cam.online ? 'online' : 'offline'} />} />
        <Meta label="Snapshot terakhir" value={<span className="font-mono text-[12px]">{ov?.at ?? cam.lastAt ?? 'Belum ada'}</span>} />
      </dl>
    </Modal>
  );
}

function Meta({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="eyebrow mb-1">{label}</dt>
      <dd className="truncate font-medium">{value}</dd>
    </div>
  );
}

function EditNameModal({ cam, onClose }: { cam: CamInfo; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [name, setName] = useState(cam.name || `Kamera ${cam.channelNo}`);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const n = name.trim();
    if (!n) return toast('Nama kamera tidak boleh kosong', 'error');
    setSaving(true);
    try {
      const res = await api<{ message?: string }>(`/api/dvr/${cam.dvrId}/cameras/${cam.channelNo}`, { method: 'PUT', body: { name: n } });
      patchCam(camKey(cam.dvrId, cam.channelNo), { name: n });
      qc.invalidateQueries({ queryKey: ['cameras', cam.dvrId] });
      qc.invalidateQueries({ queryKey: ['gallery'] });
      toast(res.message || 'Nama kamera diperbarui', 'success');
      onClose();
    } catch (e) {
      toast(`Gagal memperbarui nama: ${(e as Error).message}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      width="sm"
      icon={<Pencil className="size-4" />}
      title="Edit nama kamera"
      footer={
        <>
          <Button onClick={onClose}>Batal</Button>
          <Button variant="primary" loading={saving} onClick={save}>
            Simpan
          </Button>
        </>
      }
    >
      <div className="mb-4 rounded-lg border border-line bg-surface-2 px-3 py-2">
        <div className="eyebrow">Perangkat & channel</div>
        <div className="mt-0.5 text-[13px] font-medium">
          {cam.dvrName || `DVR #${cam.dvrId}`} — <span className="font-mono">CH {cam.channelNo}</span>
        </div>
      </div>
      <Field label="Nama kamera" hint="Beri nama deskriptif agar posisi kamera mudah dikenali.">
        <input
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
          className="field"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && save()}
          placeholder="Lobby Utama, Pintu Masuk, Kasir 1"
        />
      </Field>
    </Modal>
  );
}

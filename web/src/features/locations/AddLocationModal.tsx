import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { MapPin } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { Button, Field } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/feedback';
import { api } from '@/lib/api';
import { qk } from '@/lib/queries';

export function AddLocationModal({ onClose, onCreated }: { onClose: () => void; onCreated?: (name: string) => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (!name.trim()) return toast('Nama lokasi wajib diisi', 'error');
    setBusy(true);
    try {
      await api('/api/locations', { method: 'POST', body: { name: name.trim(), address: address.trim() } });
      toast(`Lokasi "${name.trim()}" ditambahkan`, 'success');
      await qc.invalidateQueries({ queryKey: qk.locations });
      onCreated?.(name.trim());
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
      icon={<MapPin className="size-4" />}
      title="Tambah lokasi baru"
      footer={
        <>
          <Button onClick={onClose}>Batal</Button>
          <Button variant="primary" loading={busy} onClick={save}>
            Simpan lokasi
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3.5">
        <Field label="Nama lokasi *">
          <input autoFocus className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder="Gedung A - Lantai 1" />
        </Field>
        <Field label="Alamat (opsional)">
          <input className="field" value={address} onChange={(e) => setAddress(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} placeholder="Jl. Sudirman No. 1" />
        </Field>
      </div>
    </Modal>
  );
}

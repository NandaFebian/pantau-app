import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { MapPin, Plus, Trash2 } from 'lucide-react';
import { Page } from '@/components/layout/AppShell';
import { Badge, Button, Empty, Loading, Panel } from '@/components/ui/primitives';
import { useFeedback } from '@/components/ui/feedback';
import { api } from '@/lib/api';
import { qk, useLocations } from '@/lib/queries';
import { AddLocationModal } from './AddLocationModal';

export function LocationsPage() {
  const { toast, confirm } = useFeedback();
  const qc = useQueryClient();
  const { data: locations, isLoading } = useLocations();
  const [adding, setAdding] = useState(false);

  const remove = async (id: number, name: string) => {
    if (!(await confirm({ title: `Hapus lokasi "${name}"?`, message: 'Lokasi yang masih dipakai DVR aktif tidak dapat dihapus.', danger: true, confirmLabel: 'Hapus' }))) return;
    try {
      await api(`/api/locations/${id}`, { method: 'DELETE' });
      toast(`Lokasi "${name}" dihapus`, 'success');
      qc.invalidateQueries({ queryKey: qk.locations });
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };

  return (
    <Page className="max-w-275">
      <Panel
        title="Master lokasi"
        count={locations ? `${locations.length} lokasi` : undefined}
        countTone="neutral"
        actions={
          <Button variant="primary" icon={<Plus className="size-3.5" />} onClick={() => setAdding(true)}>
            Tambah lokasi
          </Button>
        }
      >
        {isLoading ? (
          <Loading />
        ) : !locations?.length ? (
          <Empty icon={<MapPin className="size-5" />}>Belum ada lokasi terdaftar</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Nama lokasi</th>
                  <th>Wilayah</th>
                  <th>Alamat</th>
                  <th className="col-actions"><span className="sr-only">Aksi</span></th>
                </tr>
              </thead>
              <tbody>
                {locations.map((l) => (
                  <tr key={l.id}>
                    <td className="font-medium">{l.name}</td>
                    <td>{l.region_name ? <Badge tone="accent">{l.region_name}</Badge> : <span className="text-muted">–</span>}</td>
                    <td className="text-[12.5px] text-muted">{l.address || '–'}</td>
                    <td className="col-actions text-right">
                      <Button size="xs" variant="danger" icon={<Trash2 className="size-3" />} onClick={() => remove(l.id, l.name)}>
                        Hapus
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      {adding && <AddLocationModal onClose={() => setAdding(false)} />}
    </Page>
  );
}

import { useState } from 'react';
import { Check, Save } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/feedback';
import { cn } from '@/lib/format';

/** Catatan penyebab kamera mati (diisi tim support) — PUT /api/dvr/camera-downtime/:id/note */
export function NoteInput({ logId, initial }: { logId?: number | null; initial?: string | null }) {
  const toast = useToast();
  const [value, setValue] = useState(initial || '');
  const [saved, setSaved] = useState(initial || '');
  const [busy, setBusy] = useState(false);
  const dirty = value.trim() !== saved.trim();

  const save = async () => {
    if (!logId) return;
    setBusy(true);
    try {
      await api(`/api/dvr/camera-downtime/${logId}/note`, { method: 'PUT', body: { note: value.trim() } });
      setSaved(value.trim());
      toast('Catatan tersimpan', 'success');
    } catch (e) {
      toast(`Gagal menyimpan catatan: ${(e as Error).message}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center gap-1">
      <input
        className="field w-[190px]! py-1! text-[12px]!"
        value={value}
        disabled={!logId}
        title={!logId ? 'Belum ada data riwayat, tunggu ping berikutnya' : undefined}
        placeholder="Penyebab / progres…"
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && dirty && save()}
      />
      <button
        onClick={save}
        disabled={!logId || !dirty || busy}
        title="Simpan catatan"
        className={cn(
          'grid size-7 shrink-0 cursor-pointer place-items-center rounded-md border transition-colors disabled:cursor-default',
          dirty ? 'border-accent/50 bg-accent-soft text-accent' : 'border-transparent text-faint',
        )}
      >
        {dirty ? <Save className="size-3.5" /> : <Check className="size-3.5" />}
      </button>
    </div>
  );
}

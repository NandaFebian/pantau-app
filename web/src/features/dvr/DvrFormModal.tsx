import { useEffect, useState } from 'react';
import { Info, Plus, Server, Tv } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { Button, Callout, Field } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/feedback';
import { api } from '@/lib/api';
import { useLocations } from '@/lib/queries';
import { cn } from '@/lib/format';
import type { Camera, Dvr, Protocol } from '@/lib/types';
import { AddLocationModal } from '@/features/locations/AddLocationModal';

interface ChannelState {
  on: boolean;
  name: string;
  /** Tampil di layar TV lobby (/lobby) + urutannya. Hanya untuk DVR yang sudah ada. */
  lobby: boolean;
  lobbyOrder: number;
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
const newChannel = (ch: number): ChannelState => ({ on: true, name: `Kamera ${ch}`, lobby: false, lobbyOrder: 0 });

export function DvrFormModal({ dvr, onClose, onSaved }: { dvr: Dvr | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const { data: locations = [] } = useLocations();
  const [addLoc, setAddLoc] = useState(false);
  const [saving, setSaving] = useState(false);

  const [f, setF] = useState({
    name: dvr?.name || '',
    location: dvr?.location || '',
    ip_address: dvr?.ip_address || '',
    port: String(dvr?.port ?? 80),
    protocol: (dvr?.protocol || 'auto') as Protocol,
    onvif_port: String(dvr?.onvif_port ?? 80),
    rtsp_port: String(dvr?.rtsp_port ?? 554),
    username: dvr?.username || 'admin',
    password: '',
    channel_count: dvr?.channel_count || 8,
    notes: dvr?.notes || '',
  });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((s) => ({ ...s, [k]: v }));

  const [channels, setChannels] = useState<Record<number, ChannelState>>(() =>
    Object.fromEntries(range(dvr?.channel_count || 8).map((ch) => [ch, newChannel(ch)])),
  );

  // Status lobby per channel saat modal dibuka → hanya yang berubah yang dikirim saat simpan.
  const [initialLobby, setInitialLobby] = useState<Record<number, { lobby: boolean; lobbyOrder: number }>>({});

  // Edit: ambil status terpasang, nama & status lobby tiap channel
  useEffect(() => {
    if (!dvr) return;
    api<Camera[]>(`/api/dvr/${dvr.id}/cameras`)
      .then((cams) => {
        const byCh = new Map(cams.map((c) => [c.channel_no, c]));
        const next = Object.fromEntries(
          range(dvr.channel_count).map((ch) => {
            const c = byCh.get(ch);
            return [ch, { on: !!c?.is_installed, name: c?.name ?? `Kamera ${ch}`, lobby: !!c?.is_lobby, lobbyOrder: c?.lobby_order ?? 0 }];
          }),
        );
        setChannels(next);
        setInitialLobby(Object.fromEntries(Object.entries(next).filter(([ch]) => byCh.has(Number(ch))).map(([ch, v]) => [ch, { lobby: v.lobby, lobbyOrder: v.lobbyOrder }])));
      })
      .catch(() => {});
  }, [dvr]);

  const changeCount = (n: number) => {
    set('channel_count', n);
    setChannels((prev) => Object.fromEntries(range(n).map((ch) => [ch, prev[ch] || newChannel(ch)])));
  };
  const setAll = (on: boolean) => setChannels((p) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, { ...v, on }])));

  const save = async () => {
    if (!f.name.trim() || !f.ip_address.trim()) return toast('Nama dan IP wajib diisi', 'error');
    if (!f.location) return toast('Lokasi wajib dipilih', 'error');
    const loc = locations.find((l) => l.name === f.location);
    const chList = range(f.channel_count);
    const body = {
      name: f.name.trim(),
      ip_address: f.ip_address.trim(),
      port: parseInt(f.port) || 80,
      username: f.username.trim() || 'admin',
      password: f.password,
      location: f.location,
      location_id: loc?.id ?? null,
      channel_count: f.channel_count,
      installed_channels: chList.filter((ch) => channels[ch]?.on),
      camera_names: Object.fromEntries(chList.map((ch) => [ch, channels[ch]?.name.trim() || `Kamera ${ch}`])),
      protocol: f.protocol,
      onvif_port: parseInt(f.onvif_port) || 80,
      rtsp_port: parseInt(f.rtsp_port) || 554,
      notes: f.notes.trim() || null,
    };
    setSaving(true);
    try {
      if (dvr) {
        await api(`/api/dvr/${dvr.id}`, { method: 'PUT', body });
        // Kamera yang status lobby-nya berubah (hanya channel yang sudah ada di database)
        const lobbyChanges = Object.entries(initialLobby).filter(([ch, init]) => {
          const c = channels[Number(ch)];
          return c && Number(ch) <= f.channel_count && (c.lobby !== init.lobby || (c.lobby && c.lobbyOrder !== init.lobbyOrder));
        });
        for (const [ch] of lobbyChanges) {
          const c = channels[Number(ch)];
          await api(`/api/dvr/${dvr.id}/cameras/${ch}/lobby`, { method: 'PUT', body: { is_lobby: c.lobby, lobby_order: c.lobbyOrder } });
        }
      } else await api('/api/dvr', { method: 'POST', body });
      toast(dvr ? 'DVR berhasil diperbarui' : 'DVR berhasil ditambahkan', 'success');
      onSaved();
      onClose();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const installedCount = Object.values(channels).filter((c) => c.on).length;

  return (
    <>
      <Modal
        open
        onClose={onClose}
        width="lg"
        icon={<Server className="size-4" />}
        title={dvr ? `Edit DVR — ${dvr.name}` : 'Tambah DVR baru'}
        footer={
          <>
            <Button onClick={onClose}>Batal</Button>
            <Button variant="primary" loading={saving} onClick={save}>
              Simpan DVR
            </Button>
          </>
        }
      >
        <div className="grid gap-x-4 gap-y-3.5 sm:grid-cols-2">
          <Field label="Nama DVR *">
            <input autoFocus className="field" value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="DVR-001 Lantai 1" />
          </Field>
          <Field label="Lokasi *">
            <div className="flex gap-2">
              <select className="field" value={f.location} onChange={(e) => set('location', e.target.value)}>
                <option value="">— Pilih lokasi —</option>
                {f.location && !locations.some((l) => l.name === f.location) && <option value={f.location}>{f.location}</option>}
                {locations.map((l) => (
                  <option key={l.id} value={l.name}>
                    {l.name}
                    {l.region_name ? ` (${l.region_name})` : ''}
                  </option>
                ))}
              </select>
              <Button size="md" icon={<Plus className="size-3.5" />} onClick={() => setAddLoc(true)} title="Tambah lokasi baru">
                Lokasi
              </Button>
            </div>
          </Field>
          <Field label="IP address *">
            <input className="field font-mono" value={f.ip_address} onChange={(e) => set('ip_address', e.target.value)} placeholder="192.168.1.101" />
          </Field>
          <Field label="Port HTTP">
            <input className="field font-mono" type="number" value={f.port} onChange={(e) => set('port', e.target.value)} />
          </Field>
          <Field label="Protokol / merek">
            <select className="field" value={f.protocol} onChange={(e) => set('protocol', e.target.value as Protocol)}>
              <option value="auto">Auto-detect (ISAPI → PSIA → ONVIF)</option>
              <option value="isapi">Hikvision / Infinity (ISAPI)</option>
              <option value="psia">Infinity seri lama (PSIA)</option>
              <option value="onvif">ONVIF generik (Dahua, dll)</option>
            </select>
          </Field>
          <div className={cn('grid gap-4', f.protocol === 'onvif' ? 'grid-cols-2' : 'grid-cols-1')}>
            {f.protocol === 'onvif' && (
              <Field label="Port ONVIF">
                <input className="field font-mono" type="number" value={f.onvif_port} onChange={(e) => set('onvif_port', e.target.value)} />
              </Field>
            )}
            <Field label="Port RTSP" hint="Default 554, untuk fallback snapshot FFmpeg">
              <input className="field font-mono" type="number" min={1} max={65535} value={f.rtsp_port} onChange={(e) => set('rtsp_port', e.target.value)} />
            </Field>
          </div>
          <Field label="Username DVR">
            <input className="field" value={f.username} onChange={(e) => set('username', e.target.value)} placeholder="admin" autoComplete="off" />
          </Field>
          <Field label="Password DVR" hint={dvr ? 'Kosongkan jika tidak diubah' : undefined}>
            <input className="field" type="password" value={f.password} onChange={(e) => set('password', e.target.value)} placeholder="••••••••" autoComplete="new-password" />
          </Field>
        </div>

        <div className="mt-5">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <span className="text-[12px] font-medium text-ink-2">Channel & nama kamera</span>
            <span className="font-mono text-[11px] text-muted">
              {installedCount}/{f.channel_count} terpasang
            </span>
            {dvr && (
              <span className="inline-flex items-center gap-1 text-[11px] text-muted">
                <Tv className="size-3" /> = tampilkan di Lobby
              </span>
            )}
            <select className="field h-7! w-auto! py-0! text-[12px]!" value={f.channel_count} onChange={(e) => changeCount(parseInt(e.target.value))}>
              {[4, 8, 16, 32].map((n) => (
                <option key={n} value={n}>
                  {n} channel
                </option>
              ))}
            </select>
            <div className="ml-auto flex gap-1">
              <Button size="xs" variant="ghost" onClick={() => setAll(true)}>
                Centang semua
              </Button>
              <Button size="xs" variant="ghost" onClick={() => setAll(false)}>
                Kosongkan
              </Button>
            </div>
          </div>
          <div className="grid max-h-60 grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-1.5 overflow-y-auto rounded-lg border border-line bg-surface-2 p-2">
            {range(f.channel_count).map((ch) => {
              const c = channels[ch] || { ...newChannel(ch), on: false };
              const lobbyAvailable = ch in initialLobby; // kamera sudah tersimpan di database
              return (
                <div key={ch} className={cn('flex items-center gap-2 rounded-md border bg-surface px-2 py-1.5', c.on ? 'border-line' : 'border-transparent opacity-60')}>
                  <label className="flex w-[58px] shrink-0 cursor-pointer items-center gap-1.5 font-mono text-[11.5px]">
                    <input type="checkbox" className="accent-[var(--accent)]" checked={c.on} onChange={(e) => setChannels((p) => ({ ...p, [ch]: { ...c, on: e.target.checked } }))} />
                    CH{String(ch).padStart(2, '0')}
                  </label>
                  <input
                    className="field py-1! text-[12px]!"
                    disabled={!c.on}
                    value={c.name}
                    placeholder={`Kamera ${ch}`}
                    onChange={(e) => setChannels((p) => ({ ...p, [ch]: { ...c, name: e.target.value } }))}
                  />
                  {lobbyAvailable && c.lobby && (
                    <input
                      type="number"
                      min={0}
                      max={9999}
                      aria-label={`Urutan lobby CH${ch}`}
                      title="Urutan tampil di layar lobby"
                      className="field w-12! shrink-0 px-1! py-1! text-center font-mono text-[11px]!"
                      value={c.lobbyOrder}
                      onChange={(e) => setChannels((p) => ({ ...p, [ch]: { ...c, lobbyOrder: Math.max(0, Math.min(9999, parseInt(e.target.value) || 0)) } }))}
                    />
                  )}
                  {lobbyAvailable && (
                    <button
                      type="button"
                      disabled={!c.on}
                      aria-pressed={c.lobby}
                      aria-label={`Tampilkan CH${ch} di Lobby`}
                      title={c.lobby ? 'Tampil di layar lobby — klik untuk sembunyikan' : 'Tampilkan di Lobby'}
                      onClick={() => setChannels((p) => ({ ...p, [ch]: { ...c, lobby: !c.lobby } }))}
                      className={cn(
                        'grid size-7 shrink-0 place-items-center rounded-md border transition-colors disabled:opacity-40',
                        c.lobby ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-ink)]' : 'border-line text-muted hover:text-ink-2',
                      )}
                    >
                      <Tv className="size-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <div className="mt-4">
          <Callout tone="accent" icon={<Info className="size-3.5" />}>
            <b>Auto-detect</b> disarankan — sistem mencoba ISAPI dulu lalu ONVIF, dan menyimpan protokol yang berhasil agar ping berikutnya lebih cepat.
          </Callout>
        </div>

        <Field label="Catatan (opsional)" className="mt-4">
          <textarea className="field min-h-18 resize-y" value={f.notes} onChange={(e) => set('notes', e.target.value)} placeholder="Contoh: DVR legacy tidak support API — monitor manual." />
        </Field>
      </Modal>
      {addLoc && <AddLocationModal onClose={() => setAddLoc(false)} onCreated={(n) => set('location', n)} />}
    </>
  );
}

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Globe, RefreshCw, Rocket, Zap } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { Badge, Button, Empty, Field, Loading, Segmented } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/feedback';
import { api } from '@/lib/api';
import { useBackgroundJob } from '@/lib/queries';
import type { JobStatus, Region } from '@/lib/types';

interface NtpResult {
  name?: string;
  ip_address?: string;
  model?: string;
  protocol?: string;
  status: 'queued' | 'running' | 'success' | 'retrying' | 'failed' | string;
  error?: string;
  diffSeconds?: number | null;
  after?: { timeMode?: string; timeZone?: string; ntpServer?: string; ntpPort?: number };
}
interface NtpStatus extends JobStatus {
  queuedForRetry?: number;
  results?: NtpResult[];
}

const STATUS: Record<string, [string, 'neutral' | 'accent' | 'ok' | 'warn' | 'bad']> = {
  running: ['Proses', 'accent'],
  success: ['Sukses', 'ok'],
  retrying: ['Antri retry', 'warn'],
  failed: ['Gagal', 'bad'],
};

export function BulkNtpModal({ regions, onClose, onDone }: { regions: Region[]; onClose: () => void; onDone: () => void }) {
  const [tab, setTab] = useState<'push' | 'retry' | 'audit'>('push');
  return (
    <Modal open onClose={onClose} width="xl" icon={<Globe className="size-4" />} title="Bulk push NTP & zona waktu DVR" footer={<Button onClick={onClose}>Tutup</Button>}>
      <div className="mb-4">
        <Segmented
          value={tab}
          onChange={setTab}
          options={[
            { value: 'push', label: 'Push & status perangkat' },
            { value: 'retry', label: 'Antrian retry offline' },
            { value: 'audit', label: 'Audit log' },
          ]}
        />
      </div>
      {tab === 'push' && <PushTab regions={regions} onDone={onDone} />}
      {tab === 'retry' && <RetryTab onDone={onDone} />}
      {tab === 'audit' && <AuditTab />}
    </Modal>
  );
}

function PushTab({ regions, onDone }: { regions: Region[]; onDone: () => void }) {
  const toast = useToast();
  const [server, setServer] = useState('time.rcoid.com');
  const [port, setPort] = useState('123');
  const [scope, setScope] = useState('all');
  const [regionId, setRegionId] = useState('');
  const [autoRetry, setAutoRetry] = useState(true);
  const job = useBackgroundJob<NtpStatus>('/api/dvr/ntp-bulk-push/status', { onDone });

  const start = async () => {
    try {
      const res = await api<{ message?: string }>('/api/dvr/ntp-bulk-push', {
        method: 'POST',
        body: { scope, region_id: regionId ? parseInt(regionId) : null, ntp_server: server.trim() || 'time.rcoid.com', ntp_port: parseInt(port) || 123, auto_retry_offline: autoRetry },
      });
      toast(res.message || 'Bulk push NTP dimulai', 'info');
      job.poll();
    } catch (e) {
      toast(`Gagal memulai bulk push NTP: ${(e as Error).message}`, 'error');
    }
  };

  const st = job.status;
  return (
    <>
      <div className="rounded-lg border border-line bg-surface-2 p-4">
        <div className="mb-3 text-[12.5px] font-medium">Standar konfigurasi terpusat — hanya mengubah NTP & zona waktu</div>
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="NTP server">
            <input className="field font-mono" value={server} onChange={(e) => setServer(e.target.value)} />
          </Field>
          <Field label="NTP port">
            <input className="field font-mono" type="number" min={1} max={65535} value={port} onChange={(e) => setPort(e.target.value)} />
          </Field>
          <Field label="Zona waktu">
            <input className="field" disabled value="GMT+8 (WITA / Asia/Makassar)" />
          </Field>
          <Field label="DST / NTP sync">
            <input className="field" disabled value="DST off · NTP on" />
          </Field>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-line pt-3">
          <select className="field !w-auto" value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="all">Semua DVR aktif</option>
            <option value="online">Hanya DVR online</option>
            <option value="offline">Hanya DVR offline (masuk retry)</option>
          </select>
          <select className="field !w-auto" value={regionId} onChange={(e) => setRegionId(e.target.value)}>
            <option value="">Semua wilayah</option>
            {regions.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
          <label className="flex cursor-pointer items-center gap-2 text-[12.5px]">
            <input type="checkbox" className="accent-[var(--accent)]" checked={autoRetry} onChange={(e) => setAutoRetry(e.target.checked)} />
            Auto-retry DVR offline (1m / 3m / 5m)
          </label>
          <Button variant="primary" className="ml-auto" icon={<Rocket className="size-3.5" />} loading={job.running} onClick={start}>
            {job.running ? `Memproses ${st?.completed}/${st?.total}` : 'Push ke DVR sekarang'}
          </Button>
        </div>
      </div>

      {st && st.total > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 rounded-lg border border-line px-3 py-2 text-[12.5px]">
          <b>{st.isRunning ? `Memproses ${st.completed}/${st.total} DVR…` : `Selesai (${st.completed}/${st.total} DVR)`}</b>
          <span className="text-ok">
            Berhasil & terverifikasi <b className="font-mono">{st.success || 0}</b>
          </span>
          <span className="text-bad">
            Gagal <b className="font-mono">{st.failed || 0}</b>
          </span>
          <span className="text-warn">
            Antri retry <b className="font-mono">{st.queuedForRetry || 0}</b>
          </span>
        </div>
      )}

      <div className="mt-3 max-h-[340px] overflow-auto rounded-lg border border-line">
        {!st?.results?.length ? (
          <Empty>Klik “Push ke DVR sekarang” untuk memulai bulk push konfigurasi NTP & zona waktu.</Empty>
        ) : (
          <table className="data-table text-[12px]">
            <thead>
              <tr>
                <th>DVR</th>
                <th>IP & model</th>
                <th>Protokol</th>
                <th>Status</th>
                <th>Verifikasi & keterangan</th>
              </tr>
            </thead>
            <tbody>
              {st.results.map((r, i) => {
                const [lbl, tone] = STATUS[r.status] || ['Antri', 'neutral'];
                const detail =
                  r.status === 'success'
                    ? `Terverifikasi (${r.after?.timeMode || 'NTP'}, ${r.after?.timeZone || 'CST-8:00:00'}, ${r.after?.ntpServer || 'time.rcoid.com'}:${r.after?.ntpPort || 123}${r.diffSeconds != null ? `, selisih ${r.diffSeconds}s` : ''})`
                    : r.error || '-';
                return (
                  <tr key={i}>
                    <td className="font-medium">{r.name || '-'}</td>
                    <td>
                      <div className="font-mono">{r.ip_address || '-'}</div>
                      <div className="text-[11px] text-muted">{r.model || '-'}</div>
                    </td>
                    <td className="font-mono">{r.protocol || 'auto'}</td>
                    <td>
                      <Badge tone={tone}>{lbl}</Badge>
                    </td>
                    <td className={r.status === 'success' ? 'text-ok' : 'text-muted'}>{detail}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}

interface RetryRow {
  dvr_name?: string;
  ip_address?: string;
  dvr_status?: string;
  attempts: number;
  max_attempts: number;
  status: string;
  next_retry_at?: string;
  last_error?: string;
}

function RetryTab({ onDone }: { onDone: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: ['ntp-retry'], queryFn: () => api<RetryRow[]>('/api/dvr/ntp-retry-queue') });
  const [busy, setBusy] = useState(false);

  const process = async () => {
    setBusy(true);
    try {
      const res = await api<{ message?: string }>('/api/dvr/ntp-retry-queue/process', { method: 'POST' });
      toast(res.message || 'Retry selesai diproses', 'success');
      qc.invalidateQueries({ queryKey: ['ntp-retry'] });
      onDone();
    } catch (e) {
      toast(`Gagal memproses retry: ${(e as Error).message}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="mb-3 flex items-center justify-between gap-3">
        <span className="text-[12px] text-muted">DVR offline dijadwalkan ulang otomatis tiap 1 menit jika sudah waktunya.</span>
        <Button icon={<Zap className="size-3.5" />} loading={busy} onClick={process}>
          Proses retry sekarang
        </Button>
      </div>
      <div className="max-h-[400px] overflow-auto rounded-lg border border-line">
        {isLoading ? (
          <Loading />
        ) : error ? (
          <Empty tone="bad">{(error as Error).message}</Empty>
        ) : !data?.length ? (
          <Empty>Tidak ada DVR dalam antrian retry.</Empty>
        ) : (
          <table className="data-table text-[12px]">
            <thead>
              <tr>
                <th>DVR</th>
                <th>IP / status</th>
                <th>Percobaan</th>
                <th>Jadwal berikutnya</th>
                <th>Error terakhir</th>
              </tr>
            </thead>
            <tbody>
              {data.map((r, i) => (
                <tr key={i}>
                  <td className="font-medium">{r.dvr_name || '-'}</td>
                  <td className="font-mono">
                    {r.ip_address || '-'} <span className="text-muted">({r.dvr_status || '-'})</span>
                  </td>
                  <td>
                    <span className="mr-2 font-mono">
                      {r.attempts}/{r.max_attempts}
                    </span>
                    <Badge tone={r.status === 'completed' ? 'ok' : r.status === 'pending' ? 'warn' : 'bad'}>{r.status}</Badge>
                  </td>
                  <td className="font-mono text-[11px]">{r.next_retry_at || '-'}</td>
                  <td className="text-[11px] text-muted">{r.last_error || '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}

interface AuditRow {
  created_at?: string;
  username?: string;
  action: string;
  attempt_no: number;
  dvr_name?: string;
  ip_address?: string;
  protocol?: string;
  status: string;
  verified?: number | boolean;
  error_message?: string;
}

function AuditTab() {
  const { data, isLoading, error, refetch, isFetching } = useQuery({ queryKey: ['ntp-audit'], queryFn: () => api<AuditRow[]>('/api/dvr/ntp-audit-logs?limit=100') });
  return (
    <>
      <div className="mb-3 flex items-center justify-between gap-3">
        <span className="text-[12px] text-muted">100 catatan perubahan konfigurasi NTP & zona waktu terbaru.</span>
        <Button icon={<RefreshCw className="size-3.5" />} loading={isFetching} onClick={() => refetch()}>
          Muat ulang
        </Button>
      </div>
      <div className="max-h-[400px] overflow-auto rounded-lg border border-line">
        {isLoading ? (
          <Loading />
        ) : error ? (
          <Empty tone="bad">{(error as Error).message}</Empty>
        ) : !data?.length ? (
          <Empty>Belum ada audit log konfigurasi NTP.</Empty>
        ) : (
          <table className="data-table text-[12px]">
            <thead>
              <tr>
                <th>Waktu</th>
                <th>User / aksi</th>
                <th>DVR</th>
                <th>Status</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {data.map((r, i) => (
                <tr key={i}>
                  <td className="font-mono text-[11px] whitespace-nowrap">{r.created_at || '-'}</td>
                  <td>
                    <div className="font-medium">{r.username || 'system'}</div>
                    <div className="text-[11px] text-muted">
                      {r.action} (#{r.attempt_no})
                    </div>
                  </td>
                  <td>
                    <div>{r.dvr_name || '-'}</div>
                    <div className="font-mono text-[11px] text-muted">
                      {r.ip_address || '-'} · {r.protocol || '-'}
                    </div>
                  </td>
                  <td>{r.status === 'success' && r.verified ? <Badge tone="ok">Terverifikasi</Badge> : <Badge tone="bad">{r.status}</Badge>}</td>
                  <td className="text-[11px] text-muted">{r.error_message || 'NTP & GMT+8 terverifikasi'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}

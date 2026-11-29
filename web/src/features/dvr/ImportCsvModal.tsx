import { useRef, useState } from 'react';
import { Download, FileUp, Upload } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { Button, Callout } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/feedback';
import { api, getToken } from '@/lib/api';
import { cn } from '@/lib/format';

interface Row {
  rowNum: number;
  name: string;
  ip: string;
  port: string;
  user: string;
  pass: string;
  loc: string;
  ch: string;
  proto: string;
  rtsp: string;
  notes: string;
  errors: string[];
}

const IP_RE = /^\d{1,3}(\.\d{1,3}){3}$/;

function parseLine(line: string) {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (q && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else q = !q;
    } else if (c === ',' && !q) {
      out.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  out.push(cur.trim());
  return out;
}

function parseCsv(text: string): Row[] | string {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  if (lines.length < 2) return 'File CSV harus memiliki header dan minimal 1 baris data';
  // Header dinormalisasi sama seperti UI lama: huruf kecil, hanya a-z dan _
  const header = parseLine(lines[0]).map((h) => h.toLowerCase().replace(/[^a-z_]/g, ''));
  return lines.slice(1).map((line, i) => {
    const vals = parseLine(line);
    const o: Record<string, string> = {};
    header.forEach((h, idx) => (o[h] = vals[idx] || ''));
    const r: Row = {
      rowNum: i + 2,
      name: (o.name || o.namadvr || o.nama || '').trim(),
      ip: (o.ip_address || o.ip || o.ipaddress || '').trim(),
      port: o.port || '80',
      user: o.username || 'admin',
      pass: o.password || 'admin12345',
      loc: o.location || o.lokasi || '',
      ch: o.channel_count || o.ch || '8',
      proto: o.protocol || 'auto',
      rtsp: o.rtsp_port || '',
      notes: o.notes || '',
      errors: [],
    };
    if (!r.name) r.errors.push('Nama kosong');
    if (!r.ip || !IP_RE.test(r.ip)) r.errors.push('IP tidak valid');
    if (!['auto', 'isapi', 'psia', 'onvif', ''].includes(r.proto.toLowerCase())) r.errors.push('Protokol tidak dikenal');
    return r;
  });
}

interface ImportRes {
  ok: number;
  message: string;
  results: Array<{ status: 'ok' | 'skip' | 'error'; row: number; name?: string; ip?: string; reason?: string }>;
}

export function ImportCsvModal({ onClose, onImported }: { onClose: () => void; onImported: () => void }) {
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ImportRes | null>(null);

  const valid = rows.filter((r) => !r.errors.length);

  const onFile = (f?: File) => {
    if (!f) return;
    setFileName(f.name);
    setResult(null);
    const reader = new FileReader();
    reader.onload = () => {
      const parsed = parseCsv(String(reader.result || ''));
      if (typeof parsed === 'string') {
        toast(parsed, 'error');
        setRows([]);
      } else setRows(parsed);
    };
    reader.readAsText(f, 'UTF-8');
  };

  const downloadTemplate = async () => {
    try {
      const r = await fetch('/api/dvr/import-template', { headers: { Authorization: `Bearer ${getToken()}` } });
      if (!r.ok) throw new Error('Gagal download');
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = 'template_import_dvr.csv';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (e) {
      toast(`Gagal download template: ${(e as Error).message}`, 'error');
    }
  };

  const doImport = async () => {
    setBusy(true);
    try {
      const res = await api<ImportRes>('/api/dvr/import-batch', {
        method: 'POST',
        body: {
          rows: valid.map((r) => ({
            name: r.name,
            ip_address: r.ip,
            port: parseInt(r.port) || 80,
            username: r.user || 'admin',
            password: r.pass || 'admin12345',
            location: r.loc || '',
            channel_count: parseInt(r.ch) || 8,
            protocol: r.proto || 'auto',
            rtsp_port: parseInt(r.rtsp) || 554,
            notes: r.notes || '',
          })),
        },
      });
      setResult(res);
      if (res.ok > 0) onImported();
    } catch (e) {
      toast(`Gagal import: ${(e as Error).message}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const skipped = result?.results.filter((r) => r.status === 'skip') || [];
  const errored = result?.results.filter((r) => r.status === 'error') || [];

  return (
    <Modal
      open
      onClose={onClose}
      width="xl"
      icon={<Upload className="size-4" />}
      title="Import DVR via CSV"
      footer={
        <>
          <Button onClick={onClose}>Tutup</Button>
          {rows.length > 0 && (
            <Button variant="primary" loading={busy} disabled={!valid.length || (!!result && result.ok > 0)} icon={<Upload className="size-3.5" />} onClick={doImport}>
              {result && result.ok > 0 ? 'Selesai' : `Import ${valid.length} DVR`}
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        <input ref={fileRef} type="file" accept=".csv,.txt" className="hidden" onChange={(e) => onFile(e.target.files?.[0])} />
        <Button icon={<FileUp className="size-3.5" />} onClick={() => fileRef.current?.click()}>
          Pilih file CSV
        </Button>
        <Button variant="ghost" icon={<Download className="size-3.5" />} onClick={downloadTemplate}>
          Download template
        </Button>
        <span className="font-mono text-[12px] text-muted">{fileName || 'Belum ada file dipilih'}</span>
      </div>

      {rows.length > 0 && (
        <>
          <div className="mt-4 mb-2 flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
            <span>
              {rows.length} baris — <b className="text-ok">{valid.length} siap diimport</b>, <span className="text-bad">{rows.length - valid.length} dilewati</span>
            </span>
            <span className="text-[11.5px] text-muted">Baris merah memiliki masalah dan tidak akan diimport</span>
          </div>
          <div className="max-h-[340px] overflow-auto rounded-lg border border-line">
            <table className="data-table min-w-[760px] text-[12px]">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Nama DVR</th>
                  <th>IP</th>
                  <th>Port</th>
                  <th>User</th>
                  <th>Pass</th>
                  <th>Lokasi</th>
                  <th>Ch</th>
                  <th>Protokol</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.rowNum} className={cn(r.errors.length && '[&>td]:!bg-bad-soft')}>
                    <td className="font-mono text-muted">{r.rowNum}</td>
                    <td>{r.name || <i className="text-faint">kosong</i>}</td>
                    <td className="font-mono">{r.ip || <i className="text-faint">kosong</i>}</td>
                    <td className="font-mono">{r.port}</td>
                    <td>{r.user}</td>
                    <td>{r.pass ? '••••••' : '-'}</td>
                    <td>{r.loc || '-'}</td>
                    <td className="font-mono">{r.ch}</td>
                    <td className="font-mono">{r.proto}</td>
                    <td>{r.errors.length ? <span className="text-bad">{r.errors.join(', ')}</span> : <span className="text-ok">Siap</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {result && (
        <div className="mt-4 flex flex-col gap-2">
          <Callout tone={result.ok > 0 ? 'ok' : 'warn'}>
            <b>{result.message}</b>
          </Callout>
          {skipped.length > 0 && (
            <div className="text-[12px] text-warn">
              <b>Dilewati:</b>
              {skipped.map((r) => (
                <div key={r.row}>
                  Baris {r.row}: {r.name || r.ip} — {r.reason}
                </div>
              ))}
            </div>
          )}
          {errored.length > 0 && (
            <div className="text-[12px] text-bad">
              <b>Error:</b>
              {errored.map((r) => (
                <div key={r.row}>
                  Baris {r.row}: {r.name || r.ip} — {r.reason}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

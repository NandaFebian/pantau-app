// Layar TV lobby (/lobby): tanpa login & tanpa sidebar. Akses lewat whitelist IP atau ?key= (disimpan sekali).
// Rotasi: Ringkasan → Kamera Kunci → ulangi. Data dari /api/lobby (cache poller server).
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { LobbyConfig, LobbySummary } from '@/lib/types';
import './lobby.css';

const SUMMARY_REFRESH_MS = 15_000;
const CONFIG_RETRY_MS = 10_000;
const STALE_MS = 2 * 60_000;
const PAGE_RELOAD_MS = 6 * 60 * 60_000;
const STREAM_RECONNECT_MS = 25 * 60_000; // server memutus stream MJPEG di 30 menit
const STREAM_RETRY_MS = 30_000;
const MAX_DVR_ROWS = 9; // muat di kartu Status DVR pada 1080p (baris ±54px)
const MAX_HDD_ROWS = 6;

class LobbyHttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function lobbyFetch<T>(path: string, key: string): Promise<T> {
  // fetch biasa (bukan api()): tanpa JWT dan tidak memicu logout web utama.
  // Tanpa key tetap dicoba: IP layar yang terdaftar di LOBBY_ALLOWED_IPS boleh masuk tanpa key.
  const res = await fetch(path, { headers: key ? { 'x-lobby-key': key } : {}, cache: 'no-store' });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new LobbyHttpError(res.status, (body as { error?: string }).error || `HTTP ${res.status}`);
  return body as T;
}

const pad = (n: number) => String(n).padStart(2, '0');
const hms = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const tanggal = (d: Date) => d.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

type LobbyTheme = 'dark' | 'light';
const THEME_STORAGE_KEY = 'lobby_theme';

/**
 * Tema layar lobby. Urutan sumber: ?theme= di URL (untuk TV kiosk tanpa mouse), lalu pilihan
 * terakhir di browser ini, lalu gelap. Ganti lewat tombol di header atau tombol keyboard "T".
 * Pilihan juga ditulis ke URL supaya tetap berlaku setelah reload otomatis 6 jam.
 */
function useLobbyTheme() {
  const [theme, setTheme] = useState<LobbyTheme>(() => {
    const fromUrl = new URLSearchParams(window.location.search).get('theme');
    if (fromUrl === 'light' || fromUrl === 'dark') return fromUrl;
    return localStorage.getItem(THEME_STORAGE_KEY) === 'light' ? 'light' : 'dark';
  });

  useEffect(() => {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
    const url = new URL(window.location.href);
    url.searchParams.set('theme', theme);
    window.history.replaceState(null, '', url);
  }, [theme]);

  const toggle = useCallback(() => setTheme((t) => (t === 'dark' ? 'light' : 'dark')), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 't') toggle();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle]);

  return [theme, toggle] as const;
}

const ThemeContext = createContext<{ theme: LobbyTheme; toggle: () => void }>({ theme: 'dark', toggle: () => {} });

export function LobbyPage() {
  const [theme, toggleTheme] = useLobbyTheme();
  const themeCtx = useMemo(() => ({ theme, toggle: toggleTheme }), [theme, toggleTheme]);
  return (
    <ThemeContext.Provider value={themeCtx}>
      <LobbyScreen />
    </ThemeContext.Provider>
  );
}

const KEY_STORAGE_KEY = 'lobby_key';

/**
 * Key lobby: ?key= di URL disimpan di browser ini lalu dihapus dari address bar, jadi cukup
 * dibuka sekali; berikutnya /lobby saja. Tanpa key sama sekali → '' (andalkan whitelist IP).
 */
function useLobbyKey() {
  const key = useMemo(() => {
    const fromUrl = new URLSearchParams(window.location.search).get('key');
    try {
      if (fromUrl) localStorage.setItem(KEY_STORAGE_KEY, fromUrl);
      return fromUrl || localStorage.getItem(KEY_STORAGE_KEY) || '';
    } catch {
      return fromUrl || ''; // localStorage diblokir browser
    }
  }, []);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('key')) return;
    url.searchParams.delete('key');
    window.history.replaceState(null, '', url);
  }, []);

  return key;
}

function LobbyScreen() {
  const { theme } = useContext(ThemeContext);
  const key = useLobbyKey();

  // Reload penuh berkala untuk mencegah memory leak di browser TV yang menyala terus.
  useEffect(() => {
    const t = setTimeout(() => window.location.reload(), PAGE_RELOAD_MS);
    return () => clearTimeout(t);
  }, []);

  const config = useQuery({
    queryKey: ['lobby', 'config', key],
    queryFn: () => lobbyFetch<LobbyConfig>('/api/lobby/config', key),
    staleTime: Infinity,
    retry: (_count, err) => !(err instanceof LobbyHttpError && err.status === 401),
    retryDelay: CONFIG_RETRY_MS,
  });

  const summary = useQuery({
    queryKey: ['lobby', 'summary', key],
    queryFn: () => lobbyFetch<LobbySummary>('/api/lobby/summary', key),
    refetchInterval: SUMMARY_REFRESH_MS,
    refetchIntervalInBackground: true,
    retry: false,
  });

  const cameras = config.data?.cameras ?? [];
  const hasCameras = cameras.length > 0;
  const [slide, setSlide] = useState<'summary' | 'cameras'>('summary');

  useEffect(() => {
    if (!hasCameras) {
      setSlide('summary');
      return;
    }
    const rot = config.data!.rotation;
    const sec = slide === 'summary' ? rot.summarySec : rot.camerasSec;
    const t = setTimeout(() => setSlide((s) => (s === 'summary' ? 'cameras' : 'summary')), Math.max(5, sec) * 1000);
    return () => clearTimeout(t);
  }, [slide, hasCameras, config.data]);

  const authErr = [config.error, summary.error].find((e) => e instanceof LobbyHttpError && [401, 403, 503].includes(e.status)) as
    | LobbyHttpError
    | undefined;
  if (authErr && !summary.data) {
    return (
      <div className="lobby" data-theme={theme}>
        <div className="lobby-message">
          <div>
            {authErr.status === 401
              ? key
                ? 'Key lobby salah'
                : 'Key lobby tidak ada'
              : authErr.status === 403
                ? 'IP layar ini tidak diizinkan'
                : 'Layar lobby belum siap'}
            <p>
              {authErr.status === 401
                ? 'Buka sekali dengan alamat /lobby?key=…, atau daftarkan IP layar ini di LOBBY_ALLOWED_IPS.'
                : authErr.message}
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="lobby" data-theme={theme}>
      <section className="lobby-slide" data-hidden={slide !== 'summary'}>
        <SummarySlide data={summary.data} receivedAt={summary.dataUpdatedAt} error={summary.error ? summary.error.message : null} />
      </section>
      {hasCameras && (
        <section className="lobby-slide" data-hidden={slide !== 'cameras'}>
          <CamerasSlide config={config.data!} lobbyKey={key} updatedAt={summary.data?.updatedAt} />
        </section>
      )}
    </div>
  );
}

function ThemeButton() {
  const { theme, toggle } = useContext(ThemeContext);
  return (
    <button type="button" className="lobby-theme-btn" onClick={toggle} title="Ganti tema (tombol T)">
      {theme === 'dark' ? '☀ Mode terang' : '☾ Mode gelap'}
    </button>
  );
}

function Header({ data, receivedAt, error }: { data?: LobbySummary; receivedAt: number; error: string | null }) {
  const now = useNow();
  // Umur data = ageSec (jam server) + waktu sejak respons diterima (jam TV, hanya selisih).
  // Tidak membandingkan updatedAt langsung dengan jam TV yang sering tidak akurat.
  const updated = data ? new Date(data.updatedAt) : null;
  const stale = !data || data.ageSec * 1000 + (now.getTime() - receivedAt) > STALE_MS;
  const warn = error ? `Gagal mengambil data: ${error}` : data?.lastError ? `Poller error: ${data.lastError}` : stale ? 'Data lebih dari 2 menit tidak diperbarui' : null;
  return (
    <header className="lobby-head">
      <div className="lobby-head-left">
        <div className="lobby-head-row">
          <h1 className="lobby-title">Status CCTV · Pantau</h1>
          {warn && (
            <span className="lobby-stale" role="status">
              ⚠ {warn}
            </span>
          )}
        </div>
        <div className="lobby-head-row">
          <span className="lobby-date">{tanggal(now)}</span>
          <ThemeButton />
        </div>
      </div>
      <div className="lobby-head-right">
        <time className="lobby-clock">{hms(now)}</time>
        <span className="lobby-updated">Update terakhir: {updated ? hms(updated) : '—'}</span>
      </div>
    </header>
  );
}

function SummarySlide({ data, receivedAt, error }: { data?: LobbySummary; receivedAt: number; error: string | null }) {
  if (!data) {
    return (
      <>
        <Header data={data} receivedAt={receivedAt} error={error} />
        <div className="lobby-message" style={{ position: 'relative', flex: 1 }}>
          Memuat data…
        </div>
      </>
    );
  }

  const offline = data.dvrs.filter((d) => d.status === 'offline');
  const warning = data.dvrs.filter((d) => d.status === 'warning');
  const okCount = data.dvrs.length - offline.length - warning.length;
  const problems = [...offline, ...warning];
  const shownDvrs = problems.slice(0, MAX_DVR_ROWS);
  const pct = data.cameras.total ? Math.round((data.cameras.online / data.cameras.total) * 100) : 0;
  const camTone = data.cameras.online === data.cameras.total ? 'ok' : pct >= 90 ? 'warning' : 'bad';
  const shownHdd = data.hddIssues.slice(0, MAX_HDD_ROWS);
  const statusTone = data.status === 'ok' ? 'ok' : data.status === 'warning' ? 'warning' : 'bad';

  return (
    <>
      <Header data={data} receivedAt={receivedAt} error={error} />

      {data.status === 'critical' && (
        <div className="lobby-banner" role="alert">
          ⚠ PERHATIAN: {[offline.length > 0 && `${offline.length} DVR offline`, data.hddIssues.length > 0 && `${data.hddIssues.length} HDD bermasalah`].filter(Boolean).join(' · ')}
        </div>
      )}

      <div className="lobby-grid">
        <article className="lobby-card lobby-span-4" data-tone={camTone}>
          <h2>Kamera Online</h2>
          <div className="lobby-stack">
            <div className="lobby-kpi">
              {data.cameras.online.toLocaleString('id-ID')} / {data.cameras.total.toLocaleString('id-ID')}
            </div>
            <div className="lobby-bar">
              <span data-tone={camTone} style={{ width: `${pct}%` }} />
            </div>
            <div className="lobby-note">{pct}% kamera terpasang online</div>
          </div>
        </article>

        <article className="lobby-card lobby-span-3" data-tone={statusTone}>
          <h2>Status Keseluruhan</h2>
          <div className="lobby-stack tight">
            <div className="lobby-kpi" data-tone={statusTone}>
              {data.status === 'ok' ? 'NORMAL' : data.status === 'warning' ? 'PERINGATAN' : 'KRITIS'}
            </div>
            <div className="lobby-note">{data.dvrs.length} DVR dipantau</div>
          </div>
        </article>

        <article className="lobby-card lobby-span-5" data-tone={offline.length ? 'bad' : warning.length ? 'warning' : 'ok'} style={{ justifyContent: 'flex-start' }}>
          <h2>Status DVR</h2>
          <div className="lobby-chips">
            <span className="lobby-chip" data-tone="bad" role="status">
              Offline <span className="lobby-mono">{offline.length}</span>
            </span>
            <span className="lobby-chip" data-tone="warning" role="status">
              Warning <span className="lobby-mono">{warning.length}</span>
            </span>
            <span className="lobby-chip" data-tone="ok" role="status">
              Normal <span className="lobby-mono">{okCount}</span>
            </span>
          </div>
          {problems.length === 0 ? (
            <div className="lobby-allgood" style={{ margin: 'auto 0' }}>
              Semua {data.dvrs.length} DVR normal
            </div>
          ) : (
            <>
              <ul className="lobby-dvr-list" style={{ flex: 1 }}>
                {shownDvrs.map((d) => (
                  <li key={d.id}>
                    <span className="lobby-dvr-name">{d.name}</span>
                    <span className="lobby-dvr-meta">
                      <span className="lobby-mono">
                        {d.camerasOnline}/{d.camerasTotal}
                      </span>
                      <span className="lobby-badge" data-tone={d.status === 'offline' ? 'bad' : 'warning'}>
                        {d.status === 'offline' ? 'OFFLINE' : 'WARNING'}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
              {problems.length > shownDvrs.length && (
                <div className="lobby-card-foot lobby-note">+{problems.length - shownDvrs.length} DVR bermasalah lainnya</div>
              )}
            </>
          )}
        </article>

        <article className="lobby-card lobby-span-4" data-tone={data.hddIssues.length ? 'bad' : 'ok'}>
          <h2>Status HDD</h2>
          {data.hddIssues.length === 0 ? (
            <div className="lobby-allgood">✓ Semua HDD normal</div>
          ) : (
            <div className="lobby-stack tight">
              <ul className="lobby-pills">
                {shownHdd.map((h) => (
                  <li key={`${h.dvr}-${h.slot}`} className="lobby-pill" data-tone="bad">
                    {h.dvr} · HDD {h.slot} · {h.status}
                  </li>
                ))}
              </ul>
              {data.hddIssues.length > shownHdd.length && <div className="lobby-note">+{data.hddIssues.length - shownHdd.length} HDD lainnya</div>}
            </div>
          )}
        </article>

        <article className="lobby-card lobby-span-3" data-tone="ok">
          <h2>Bandwidth</h2>
          <div className="lobby-stack tight">
            <div className="lobby-kpi">{data.bandwidthMbps.toLocaleString('id-ID', { maximumFractionDigits: 1 })} Mbps</div>
            <div className="lobby-note">Throughput server dashboard</div>
          </div>
        </article>
      </div>
    </>
  );
}

function CamerasSlide({ config, lobbyKey, updatedAt }: { config: LobbyConfig; lobbyKey: string; updatedAt?: string }) {
  const now = useNow();
  const n = config.cameras.length;
  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  return (
    <>
      <header className="lobby-head">
        <div className="lobby-head-left">
          <h1 className="lobby-title">Kamera Kunci</h1>
          <div className="lobby-head-row">
            <span className="lobby-date">{tanggal(now)}</span>
            <ThemeButton />
          </div>
        </div>
        <div className="lobby-head-right inline">
          <span className="lobby-updated">Update terakhir: {updatedAt ? hms(new Date(updatedAt)) : '—'}</span>
          <time className="lobby-clock">{hms(now)}</time>
        </div>
      </header>
      <div className="lobby-cams" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)`, gridTemplateRows: `repeat(${rows}, 1fr)` }}>
        {config.cameras.map((c) =>
          config.streamBaseUrl ? (
            <figure className="lobby-tile" key={c.id}>
              <iframe title={c.name} src={`${config.streamBaseUrl}/stream.html?src=${encodeURIComponent(c.src)}&mode=webrtc,mse`} allow="autoplay" />
              <figcaption className="lobby-tile-label">{c.name}</figcaption>
            </figure>
          ) : (
            <MjpegTile key={c.id} name={c.name} src={c.src} lobbyKey={lobbyKey} />
          ),
        )}
      </div>
    </>
  );
}

/**
 * Ubin kamera MJPEG via <img>. Ganti src (reconnect berkala / coba lagi) membatalkan koneksi lama.
 * Daftar kamera tidak berubah selama halaman hidup, jadi tidak ada unmount yang perlu memutus stream.
 */
function MjpegTile({ name, src, lobbyKey }: { name: string; src: string; lobbyKey: string }) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const t = setInterval(() => setAttempt((a) => a + 1), STREAM_RECONNECT_MS);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!failed) return;
    const t = setTimeout(() => {
      setFailed(false);
      setAttempt((a) => a + 1);
    }, STREAM_RETRY_MS);
    return () => clearTimeout(t);
  }, [failed]);

  const url = `${src}?${lobbyKey ? `key=${encodeURIComponent(lobbyKey)}&` : ''}r=${attempt}`;
  return (
    <figure className="lobby-tile" data-failed={failed}>
      {failed ? <div className="lobby-offline">Kamera offline</div> : <img src={url} alt="" onError={() => setFailed(true)} />}
      <figcaption className="lobby-tile-label">{name}</figcaption>
    </figure>
  );
}

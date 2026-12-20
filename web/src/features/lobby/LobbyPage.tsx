// Layar TV lobby (/lobby?key=…): tanpa login & tanpa sidebar.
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
const MAX_DVR_ROWS = 14;
const MAX_HDD_ROWS = 6;

class LobbyHttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function lobbyFetch<T>(path: string, key: string): Promise<T> {
  // fetch biasa (bukan api()): tanpa JWT dan tidak memicu logout web utama.
  const res = await fetch(path, { headers: { 'x-lobby-key': key }, cache: 'no-store' });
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

function LobbyScreen() {
  const { theme } = useContext(ThemeContext);
  const key = useMemo(() => new URLSearchParams(window.location.search).get('key') || '', []);

  // Reload penuh berkala untuk mencegah memory leak di browser TV yang menyala terus.
  useEffect(() => {
    const t = setTimeout(() => window.location.reload(), PAGE_RELOAD_MS);
    return () => clearTimeout(t);
  }, []);

  const config = useQuery({
    queryKey: ['lobby', 'config', key],
    queryFn: () => lobbyFetch<LobbyConfig>('/api/lobby/config', key),
    enabled: !!key,
    staleTime: Infinity,
    retry: (_count, err) => !(err instanceof LobbyHttpError && err.status === 401),
    retryDelay: CONFIG_RETRY_MS,
  });

  const summary = useQuery({
    queryKey: ['lobby', 'summary', key],
    queryFn: () => lobbyFetch<LobbySummary>('/api/lobby/summary', key),
    enabled: !!key,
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

  if (!key) {
    return (
      <div className="lobby" data-theme={theme}>
        <div className="lobby-message">
          <div>
            Key lobby tidak ada
            <p>Buka halaman ini dengan alamat /lobby?key=…</p>
          </div>
        </div>
      </div>
    );
  }

  const authErr = [config.error, summary.error].find((e) => e instanceof LobbyHttpError && [401, 403, 503].includes(e.status)) as
    | LobbyHttpError
    | undefined;
  if (authErr && !summary.data) {
    return (
      <div className="lobby" data-theme={theme}>
        <div className="lobby-message">
          <div>
            {authErr.status === 401 ? 'Key lobby salah' : authErr.status === 403 ? 'IP layar ini tidak diizinkan' : 'Layar lobby belum siap'}
            <p>{authErr.message}</p>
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
          <CamerasSlide config={config.data!} lobbyKey={key} />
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
      <div>
        <div className="lobby-title">Status CCTV · Pantau</div>
        <div className="lobby-sub">
          {tanggal(now)}
          <ThemeButton />
        </div>
        {warn && <div className="lobby-stale">⚠ {warn}</div>}
      </div>
      <div>
        <div className="lobby-clock">{hms(now)}</div>
        <div className="lobby-updated">Update terakhir: {updated ? hms(updated) : '—'}</div>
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

  return (
    <>
      <Header data={data} receivedAt={receivedAt} error={error} />

      {data.status === 'critical' && (
        <div className="lobby-banner" role="alert">
          ⚠ PERHATIAN:
          {offline.length > 0 && <span>{offline.length} DVR offline</span>}
          {offline.length > 0 && data.hddIssues.length > 0 && <span>·</span>}
          {data.hddIssues.length > 0 && <span>{data.hddIssues.length} HDD bermasalah</span>}
        </div>
      )}

      <div className="lobby-grid">
        <div className="lobby-card" data-tone={camTone}>
          <h2>Kamera Online</h2>
          <div className="lobby-big">
            {data.cameras.online.toLocaleString('id-ID')}
            <small> / {data.cameras.total.toLocaleString('id-ID')}</small>
          </div>
          <div className="lobby-bar">
            <span style={{ width: `${pct}%`, background: `var(--lb-${camTone === 'bad' ? 'bad' : camTone === 'warning' ? 'warn' : 'ok'})` }} />
          </div>
          <div className="lobby-note">{pct}% kamera terpasang online</div>
        </div>

        <div className="lobby-card" data-tone={offline.length ? 'bad' : warning.length ? 'warning' : 'ok'} style={{ gridRow: 'span 2' }}>
          <h2>Status DVR</h2>
          <div className="lobby-counts">
            <span className="lobby-badge" data-tone="ok">{okCount} normal</span>
            <span className="lobby-badge" data-tone="warning">{warning.length} peringatan</span>
            <span className="lobby-badge" data-tone="offline">{offline.length} offline</span>
          </div>
          {problems.length === 0 ? (
            <div className="lobby-allgood">Semua {data.dvrs.length} DVR normal</div>
          ) : (
            <>
              <ul className="lobby-list two">
                {shownDvrs.map((d) => (
                  <li key={d.id}>
                    <span className="lobby-dot" data-tone={d.status} />
                    <span>{d.name}</span>
                    <span className="lobby-mono">{d.status === 'offline' ? 'OFFLINE' : `${d.camerasOnline}/${d.camerasTotal}`}</span>
                  </li>
                ))}
              </ul>
              {problems.length > shownDvrs.length && <div className="lobby-note">+{problems.length - shownDvrs.length} DVR bermasalah lainnya</div>}
            </>
          )}
        </div>

        <div className="lobby-card" data-tone={data.hddIssues.length ? 'bad' : 'ok'}>
          <h2>Status HDD</h2>
          {data.hddIssues.length === 0 ? (
            <div className="lobby-allgood">Semua HDD normal</div>
          ) : (
            <>
              <ul className="lobby-list">
                {shownHdd.map((h) => (
                  <li key={`${h.dvr}-${h.slot}`}>
                    <span className="lobby-dot" data-tone="bad" />
                    <span>
                      {h.dvr} · HDD {h.slot}
                    </span>
                    <span className="lobby-mono">{h.status}</span>
                  </li>
                ))}
              </ul>
              {data.hddIssues.length > shownHdd.length && <div className="lobby-note">+{data.hddIssues.length - shownHdd.length} lainnya</div>}
            </>
          )}
        </div>

        <div className="lobby-card" data-tone="ok">
          <h2>Traffic Server</h2>
          <div className="lobby-big">
            {data.bandwidthMbps.toLocaleString('id-ID', { maximumFractionDigits: 2 })}
            <small> Mbps</small>
          </div>
          <div className="lobby-note">Throughput server dashboard</div>
        </div>

        <div className="lobby-card" data-tone={data.status === 'ok' ? 'ok' : data.status === 'warning' ? 'warning' : 'bad'}>
          <h2>Status Keseluruhan</h2>
          <div className="lobby-big" style={{ fontSize: '3.4em', color: `var(--lb-${data.status === 'ok' ? 'ok' : data.status === 'warning' ? 'warn' : 'bad'})` }}>
            {data.status === 'ok' ? 'NORMAL' : data.status === 'warning' ? 'PERINGATAN' : 'KRITIS'}
          </div>
          <div className="lobby-note">{data.dvrs.length} DVR dipantau</div>
        </div>
      </div>
    </>
  );
}

function CamerasSlide({ config, lobbyKey }: { config: LobbyConfig; lobbyKey: string }) {
  const n = config.cameras.length;
  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  return (
    <>
      <header className="lobby-head">
        <div className="lobby-title">Kamera Kunci</div>
        <ClockSmall />
      </header>
      <div className="lobby-cams" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)`, gridTemplateRows: `repeat(${rows}, 1fr)` }}>
        {config.cameras.map((c) => (
          <div className="lobby-tile" key={c.id}>
            {config.streamBaseUrl ? (
              <iframe
                title={c.name}
                src={`${config.streamBaseUrl}/stream.html?src=${encodeURIComponent(c.src)}&mode=webrtc,mse`}
                allow="autoplay"
              />
            ) : (
              <MjpegStream src={c.src} lobbyKey={lobbyKey} />
            )}
            <div className="lobby-tile-label">{c.name}</div>
          </div>
        ))}
      </div>
    </>
  );
}

function ClockSmall() {
  const now = useNow();
  return <div className="lobby-clock" style={{ fontSize: '2.2em' }}>{hms(now)}</div>;
}

/**
 * Stream MJPEG via <img>. Ganti src (reconnect berkala / coba lagi) membatalkan koneksi lama.
 * Daftar kamera tidak berubah selama halaman hidup, jadi tidak ada unmount yang perlu memutus stream.
 */
function MjpegStream({ src, lobbyKey }: { src: string; lobbyKey: string }) {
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

  const url = `${src}?key=${encodeURIComponent(lobbyKey)}&r=${attempt}`;
  return (
    <>
      {!failed && <img src={url} alt="" onError={() => setFailed(true)} />}
      {failed && <div className="lobby-offline">Kamera offline</div>}
    </>
  );
}

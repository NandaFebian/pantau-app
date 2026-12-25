import { useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { ArrowRight, Loader2 } from 'lucide-react';
import { useAuth } from '@/auth/AuthContext';
import type { ApiError } from '@/lib/api';

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  // true bila server menolak password bawaan dan meminta password baru.
  const [mustChange, setMustChange] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (mustChange && newPassword !== repeat) return setError('Kedua password baru tidak sama');
    setBusy(true);
    try {
      await login(username.trim(), password, mustChange ? newPassword : undefined);
      // Kompatibel dengan link lama /?redirect=live
      if (params.get('redirect') === 'live') navigate('/live', { replace: true });
    } catch (err) {
      const { code, status, message } = err as ApiError;
      if (code === 'PASSWORD_CHANGE_REQUIRED') {
        setMustChange(true);
      } else if (mustChange && status === 401) {
        // Password bawaan sudah diganti: oleh orang lain, atau dari sini tetapi jawaban server hilang.
        setMustChange(false);
        setPassword('');
        setNewPassword('');
        setRepeat('');
        setError(`Password akun ${username.trim()} sudah diganti. Masuk dengan password yang baru.`);
      } else {
        setError(message);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative flex min-h-full items-center justify-center overflow-hidden p-6">
      <div className="grid-backdrop pointer-events-none absolute inset-0 opacity-60" />
      <div className="pointer-events-none absolute -top-40 left-1/2 h-105 w-180 -translate-x-1/2 rounded-full bg-accent/10 blur-[120px]" />

      <form onSubmit={submit} className="animate-pop relative w-full max-w-95">
        <div className="mb-7 flex items-center gap-3">
          <div className="relative grid size-11 place-items-center rounded-xl border border-line-strong bg-surface">
            <span className="size-4 rounded-full border-[2.5px] border-ok" />
            <span className="led led-ok led-pulse absolute top-1.5 right-1.5 size-1.5!" />
          </div>
          <div>
            <div className="text-[19px] font-semibold tracking-tight">DVR Monitor</div>
            <div className="eyebrow">Pusat pemantauan CCTV</div>
          </div>
        </div>

        <div className="rounded-xl border border-line bg-surface p-6 shadow-pop">
          <h1 className="text-[15px] font-semibold">{mustChange ? 'Buat password baru' : 'Masuk ke konsol'}</h1>
          <p id="login-note" className="mt-1 mb-5 text-[12.5px] text-muted">
            {mustChange
              ? `Password akun ${username.trim()} masih bawaan dan diketahui publik. Buat password baru untuk masuk.`
              : 'Gunakan akun dashboard Anda, bukan akun DVR.'}
          </p>

          {error && <div role="alert" className="mb-4 rounded-lg bg-bad-soft px-3 py-2 text-[12.5px] text-bad">{error}</div>}

          <label className="mb-3.5 block" hidden={mustChange}>
            <span className="mb-1.5 block text-[12px] font-medium text-ink-2">Username</span>
            <input className="field py-2!" autoFocus autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} placeholder="admin" />
          </label>
          <label className="mb-5 block" hidden={mustChange}>
            <span className="mb-1.5 block text-[12px] font-medium text-ink-2">Password</span>
            <input className="field py-2!" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" />
          </label>
          {mustChange && (
            <>
              <label className="mb-3.5 block">
                <span className="mb-1.5 block text-[12px] font-medium text-ink-2">Password baru (minimal 6 karakter)</span>
                <input className="field py-2!" type="password" name="new-password" autoComplete="new-password" aria-describedby="login-note" autoFocus required minLength={6} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
              </label>
              <label className="mb-5 block">
                <span className="mb-1.5 block text-[12px] font-medium text-ink-2">Ulangi password baru</span>
                <input className="field py-2!" type="password" name="repeat-password" autoComplete="new-password" required value={repeat} onChange={(e) => setRepeat(e.target.value)} />
              </label>
            </>
          )}
          <button
            type="submit"
            disabled={busy || !username || !password}
            className="flex h-10 w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-accent text-[13.5px] font-semibold text-accent-ink transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? <Loader2 className="size-4 animate-spin" /> : <ArrowRight className="size-4" />}
            {mustChange ? 'Simpan dan masuk' : 'Masuk'}
          </button>
        </div>
        <p className="mt-4 text-center font-mono text-[10.5px] tracking-wider text-faint uppercase">Hikvision · ISAPI · ONVIF · PSIA</p>
      </form>
    </div>
  );
}

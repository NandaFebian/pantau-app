import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, Info, TriangleAlert, XCircle } from 'lucide-react';
import { Modal } from './Modal';
import { Button } from './primitives';
import { cn } from '@/lib/format';

/* =========================================================
   Toast + Confirm + Prompt — satu provider, pengganti
   toast() / confirm() / prompt() bawaan browser di UI lama.
   ========================================================= */

type ToastType = 'success' | 'error' | 'info' | '';
interface ToastItem {
  id: number;
  msg: string;
  type: ToastType;
}

interface ConfirmOpts {
  title: string;
  message?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
}
interface PromptOpts {
  title: string;
  label: string;
  placeholder?: string;
  confirmLabel?: string;
}

interface FeedbackCtx {
  toast: (msg: string, type?: ToastType) => void;
  confirm: (o: ConfirmOpts) => Promise<boolean>;
  prompt: (o: PromptOpts) => Promise<string | null>;
}

const Ctx = createContext<FeedbackCtx | null>(null);

export function FeedbackProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const idRef = useRef(0);

  const [confirmState, setConfirmState] = useState<(ConfirmOpts & { resolve: (v: boolean) => void }) | null>(null);
  const [promptState, setPromptState] = useState<(PromptOpts & { resolve: (v: string | null) => void }) | null>(null);
  const [promptValue, setPromptValue] = useState('');

  const toast = useCallback((msg: string, type: ToastType = '') => {
    const id = ++idRef.current;
    setToasts((t) => [...t.slice(-3), { id, msg, type }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), type === 'error' ? 5000 : 3200);
  }, []);

  const confirm = useCallback((o: ConfirmOpts) => new Promise<boolean>((resolve) => setConfirmState({ ...o, resolve })), []);
  const prompt = useCallback(
    (o: PromptOpts) =>
      new Promise<string | null>((resolve) => {
        setPromptValue('');
        setPromptState({ ...o, resolve });
      }),
    [],
  );

  const closeConfirm = (v: boolean) => {
    confirmState?.resolve(v);
    setConfirmState(null);
  };
  const closePrompt = (v: string | null) => {
    promptState?.resolve(v);
    setPromptState(null);
  };

  return (
    <Ctx.Provider value={{ toast, confirm, prompt }}>
      {children}

      {createPortal(
        <div className="pointer-events-none fixed right-4 bottom-4 z-[70] flex w-[min(380px,calc(100vw-2rem))] flex-col gap-2">
          {toasts.map((t) => (
            <div
              key={t.id}
              className={cn(
                'animate-pop pointer-events-auto flex items-start gap-2.5 rounded-lg border bg-surface px-3.5 py-2.5 text-[13px] shadow-pop',
                t.type === 'success' ? 'border-ok/40' : t.type === 'error' ? 'border-bad/50' : 'border-line-strong',
              )}
            >
              {t.type === 'success' ? (
                <CheckCircle2 className="mt-px size-4 shrink-0 text-ok" />
              ) : t.type === 'error' ? (
                <XCircle className="mt-px size-4 shrink-0 text-bad" />
              ) : (
                <Info className="mt-px size-4 shrink-0 text-accent" />
              )}
              <span className="min-w-0 break-words">{t.msg}</span>
            </div>
          ))}
        </div>,
        document.body,
      )}

      <Modal
        open={!!confirmState}
        onClose={() => closeConfirm(false)}
        title={confirmState?.title}
        icon={confirmState?.danger ? <TriangleAlert className="size-4 text-bad" /> : undefined}
        width="sm"
        footer={
          <>
            <Button onClick={() => closeConfirm(false)}>Batal</Button>
            <Button variant={confirmState?.danger ? 'danger' : 'primary'} onClick={() => closeConfirm(true)} autoFocus>
              {confirmState?.confirmLabel || 'Ya, lanjutkan'}
            </Button>
          </>
        }
      >
        <div className="text-[13px] leading-relaxed text-ink-2">{confirmState?.message}</div>
      </Modal>

      <Modal
        open={!!promptState}
        onClose={() => closePrompt(null)}
        title={promptState?.title}
        width="sm"
        footer={
          <>
            <Button onClick={() => closePrompt(null)}>Batal</Button>
            <Button variant="primary" disabled={!promptValue.trim()} onClick={() => closePrompt(promptValue.trim())}>
              {promptState?.confirmLabel || 'Simpan'}
            </Button>
          </>
        }
      >
        <label className="flex flex-col gap-1.5">
          <span className="text-[12px] font-medium text-ink-2">{promptState?.label}</span>
          <input
            autoFocus
            className="field"
            placeholder={promptState?.placeholder}
            value={promptValue}
            onChange={(e) => setPromptValue(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && promptValue.trim() && closePrompt(promptValue.trim())}
          />
        </label>
      </Modal>
    </Ctx.Provider>
  );
}

export function useFeedback() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useFeedback harus di dalam FeedbackProvider');
  return c;
}
export const useToast = () => useFeedback().toast;

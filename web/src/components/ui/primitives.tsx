import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { cn } from '@/lib/format';

/* ---------------- Button ---------------- */
type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
type Size = 'xs' | 'sm' | 'md';

const variants: Record<Variant, string> = {
  primary: 'bg-accent text-accent-ink hover:brightness-110 font-semibold',
  secondary: 'bg-surface-2 text-ink border border-line hover:border-line-strong hover:bg-surface-3',
  ghost: 'text-ink-2 hover:text-ink hover:bg-surface-2',
  danger: 'bg-bad-soft text-bad border border-transparent hover:border-bad/40',
};
const sizes: Record<Size, string> = {
  xs: 'h-6 px-2 text-[11.5px] gap-1 rounded-md',
  sm: 'h-8 px-3 text-[12.5px] gap-1.5 rounded-md',
  md: 'h-9 px-4 text-[13px] gap-2 rounded-lg',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
  icon?: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'sm', loading, icon, className, children, disabled, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      disabled={disabled || loading}
      className={cn(
        'inline-flex shrink-0 cursor-pointer items-center justify-center whitespace-nowrap transition-[background,border-color,filter,color] disabled:cursor-not-allowed disabled:opacity-50',
        variants[variant],
        sizes[size],
        className,
      )}
      {...rest}
    >
      {loading ? <Loader2 className="size-3.5 animate-spin" /> : icon}
      {children}
    </button>
  );
});

/* ---------------- Badge ---------------- */
type Tone = 'ok' | 'bad' | 'warn' | 'info' | 'accent' | 'neutral';
const tones: Record<Tone, string> = {
  ok: 'bg-ok-soft text-ok',
  bad: 'bg-bad-soft text-bad',
  warn: 'bg-warn-soft text-warn',
  info: 'bg-info-soft text-info',
  accent: 'bg-accent-soft text-accent',
  neutral: 'bg-surface-3 text-ink-2',
};

export function Badge({ tone = 'neutral', className, children, title }: { tone?: Tone; className?: string; children: ReactNode; title?: string }) {
  return (
    <span
      title={title}
      className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-[5px] px-1.5 py-[2px] text-[11px] font-medium leading-4', tones[tone], className)}
    >
      {children}
    </span>
  );
}

export function StatusBadge({ status, labels }: { status?: string | null; labels?: [string, string, string?] }) {
  const [on, off, unk] = labels || ['Online', 'Offline', 'Belum dicek'];
  if (status === 'online')
    return (
      <Badge tone="ok">
        <span className="led led-ok size-1.5! shadow-none!" />
        {on}
      </Badge>
    );
  if (status === 'offline')
    return (
      <Badge tone="bad">
        <span className="led led-bad size-1.5! shadow-none!" />
        {off}
      </Badge>
    );
  return <Badge>{unk}</Badge>;
}

export function Led({ status, pulse }: { status?: string | null; pulse?: boolean }) {
  const cls = status === 'online' ? 'led-ok' : status === 'offline' ? 'led-bad' : status === 'warn' ? 'led-warn' : 'led-idle';
  return <span className={cn('led', cls, pulse && 'led-pulse')} />;
}

/* ---------------- Panel ---------------- */
export function Panel({
  title,
  count,
  countTone = 'bad',
  subtitle,
  actions,
  children,
  className,
  bodyClassName,
}: {
  title?: ReactNode;
  count?: ReactNode;
  countTone?: Tone;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={cn('animate-rise overflow-hidden rounded-xl border border-line bg-surface', className)}>
      {(title || actions) && (
        <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-[13.5px] font-semibold tracking-tight text-ink">{title}</h2>
              {count !== undefined && count !== null && count !== '' && <Badge tone={countTone}>{count}</Badge>}
            </div>
            {subtitle && <p className="mt-0.5 text-[12px] text-muted">{subtitle}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      {/* overflow-x-auto: tabel lebar di layar kecil bisa digeser, bukan terpotong oleh overflow-hidden section */}
      <div className={cn('overflow-x-auto', bodyClassName)}>{children}</div>
    </section>
  );
}

/* ---------------- Empty / Loading ---------------- */
export function Empty({ children, tone, icon }: { children: ReactNode; tone?: 'ok' | 'bad'; icon?: ReactNode }) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-2 px-6 py-10 text-center text-[13px]', tone === 'ok' ? 'text-ok' : tone === 'bad' ? 'text-bad' : 'text-muted')}>
      {icon}
      {children}
    </div>
  );
}

export function Loading({ label = 'Memuat…' }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 px-6 py-10 text-[13px] text-muted">
      <Loader2 className="size-4 animate-spin" />
      {label}
    </div>
  );
}

/* ---------------- Segmented control ---------------- */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  size = 'sm',
}: {
  value: T;
  onChange: (v: T) => void;
  options: Array<{ value: T; label: ReactNode }>;
  size?: 'xs' | 'sm';
}) {
  return (
    <div className="inline-flex rounded-lg border border-line bg-surface-2 p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          className={cn(
            'inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md font-medium transition-colors',
            size === 'xs' ? 'h-6 px-2 text-[11.5px]' : 'h-7 px-3 text-[12.5px]',
            value === o.value ? 'bg-surface-3 text-ink shadow-[0_0_0_1px_var(--line-strong)]' : 'text-muted hover:text-ink',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/* ---------------- Form field ---------------- */
export function Field({ label, hint, children, className }: { label: ReactNode; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cn('flex flex-col gap-1.5', className)}>
      <span className="text-[12px] font-medium text-ink-2">{label}</span>
      {children}
      {hint && <span className="text-[11.5px] text-muted">{hint}</span>}
    </label>
  );
}

export function Callout({ tone = 'neutral', children, icon }: { tone?: Tone; children: ReactNode; icon?: ReactNode }) {
  return (
    <div className={cn('flex gap-2.5 rounded-lg px-3 py-2.5 text-[12px] leading-relaxed', tones[tone])}>
      {icon && <span className="mt-px shrink-0">{icon}</span>}
      <div>{children}</div>
    </div>
  );
}

export function Code({ children }: { children: ReactNode }) {
  return <span className="font-mono text-[12px] text-ink-2">{children}</span>;
}

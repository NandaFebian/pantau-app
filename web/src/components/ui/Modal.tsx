import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { cn } from '@/lib/format';

export function Modal({
  open,
  onClose,
  title,
  icon,
  children,
  footer,
  width = 'md',
  bodyClassName,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  icon?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: 'sm' | 'md' | 'lg' | 'xl';
  bodyClassName?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  if (!open) return null;
  const w = { sm: 'max-w-[400px]', md: 'max-w-[600px]', lg: 'max-w-[780px]', xl: 'max-w-[960px]' }[width];

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-3 backdrop-blur-[2px] sm:p-6"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div role="dialog" aria-modal="true" className={cn('animate-pop flex max-h-[92vh] w-full flex-col overflow-hidden rounded-xl bg-surface shadow-pop', w)}>
        <header className="flex items-center gap-2.5 border-b border-line px-5 py-3.5">
          {icon && <span className="text-accent">{icon}</span>}
          <h3 className="min-w-0 flex-1 truncate text-[14.5px] font-semibold tracking-tight">{title}</h3>
          <button onClick={onClose} className="-mr-1.5 grid size-7 cursor-pointer place-items-center rounded-md text-muted hover:bg-surface-2 hover:text-ink" aria-label="Tutup">
            <X className="size-4" />
          </button>
        </header>
        <div className={cn('min-h-0 flex-1 overflow-y-auto px-5 py-4', bodyClassName)}>{children}</div>
        {footer && <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-line bg-surface-2/60 px-5 py-3">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}

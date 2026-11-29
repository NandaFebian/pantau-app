import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/format';

export interface MenuItem {
  label: ReactNode;
  icon?: ReactNode;
  onSelect?: () => void;
  href?: string;
  tone?: 'danger' | 'warn';
  hidden?: boolean;
}
export type MenuEntry = MenuItem | 'sep';

/** Dropdown menu yang di-portal ke body supaya tidak terpotong overflow tabel. */
export function Menu({ trigger, items, align = 'end' }: { trigger: (p: { onClick: (e: React.MouseEvent) => void; open: boolean }) => ReactNode; items: MenuEntry[]; align?: 'start' | 'end' }) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!anchor) return;
    const close = (e: Event) => {
      if (e.type === 'mousedown' && menuRef.current?.contains(e.target as Node)) return;
      setAnchor(null);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setAnchor(null);
    document.addEventListener('mousedown', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [anchor]);

  useLayoutEffect(() => {
    if (!anchor || !menuRef.current) return;
    const { offsetWidth: w, offsetHeight: h } = menuRef.current;
    const left = align === 'end' ? anchor.right - w : anchor.left;
    const top = anchor.bottom + h + 8 > window.innerHeight ? anchor.top - h - 4 : anchor.bottom + 4;
    setPos({ left: Math.max(8, Math.min(left, window.innerWidth - w - 8)), top: Math.max(8, top) });
  }, [anchor, align]);

  const visible = items.filter((i) => i === 'sep' || !i.hidden);
  // buang separator di ujung / ganda
  const cleaned = visible.filter((it, idx, arr) => it !== 'sep' || (idx > 0 && idx < arr.length - 1 && arr[idx - 1] !== 'sep'));

  return (
    <>
      {trigger({
        open: !!anchor,
        onClick: (e) => {
          e.stopPropagation();
          setPos(null);
          setAnchor(anchor ? null : (e.currentTarget as HTMLElement).getBoundingClientRect());
        },
      })}
      {anchor &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999 }}
            className="animate-pop fixed z-[60] min-w-[210px] rounded-lg bg-surface p-1 shadow-pop"
          >
            {cleaned.map((it, i) =>
              it === 'sep' ? (
                <div key={i} className="my-1 h-px bg-line" />
              ) : (
                <MenuRow key={i} item={it} close={() => setAnchor(null)} />
              ),
            )}
          </div>,
          document.body,
        )}
    </>
  );
}

function MenuRow({ item, close }: { item: MenuItem; close: () => void }) {
  const cls = cn(
    'flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[12.5px] no-underline hover:bg-surface-2',
    item.tone === 'danger' ? 'text-bad' : item.tone === 'warn' ? 'text-warn' : 'text-ink',
  );
  const content = (
    <>
      <span className="grid size-4 place-items-center text-muted [&>svg]:size-3.5">{item.icon}</span>
      {item.label}
    </>
  );
  if (item.href)
    return (
      <a role="menuitem" className={cls} href={item.href} target="_blank" rel="noopener noreferrer" onClick={close}>
        {content}
      </a>
    );
  return (
    <button
      role="menuitem"
      className={cls}
      onClick={() => {
        close();
        item.onSelect?.();
      }}
    >
      {content}
    </button>
  );
}

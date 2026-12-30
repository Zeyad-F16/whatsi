import { AnimatePresence } from 'motion/react';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useMedia } from '../lib/useMedia';
import { Sheet } from './Sheet';

/** قايمة منسدلة، وعلى الموبايل لوحة من تحت: بتقفل بـ Esc أو ضغطة بره، والأسهم بتتنقل بين الاختيارات. */
export function Popover({ label, trigger, className = '', panelClass = '', children }: {
  label: string; trigger: ReactNode; className?: string; panelClass?: string; children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const phone = useMedia('(width < 40rem), (height < 32rem) and (hover: none)');
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    (panel.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? panel.current?.querySelector<HTMLElement>('button, a'))?.focus();
    const outside = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  const close = () => { setOpen(false); button.current?.focus(); };
  const onKey = (e: KeyboardEvent) => {
    if (!open) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    if (e.key === 'Tab' && !phone) setOpen(false);
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...(panel.current?.querySelectorAll<HTMLElement>('button, a') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  };

  return (
    <div ref={root} className="relative" onKeyDown={onKey}>
      <button ref={button} type="button" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)} className={className}>{trigger}</button>
      <AnimatePresence>{open && phone && <Sheet title={label} onClose={close} role="menu" panel={panel}>{children(close)}</Sheet>}</AnimatePresence>
      {open && !phone && <div ref={panel} role="menu" aria-label={label} className={`absolute z-20 max-h-80 min-w-full animate-pop overflow-y-auto rounded-lg border border-line bg-surface p-1.5 shadow-pop ${panelClass}`}>{children(close)}</div>}
    </div>
  );
}

export const menuItem = 'flex h-10 w-full max-sm:h-12 max-sm:px-3.5 max-sm:text-base pointer-coarse:h-12 items-center gap-2.5 rounded-md px-3 text-start text-sm whitespace-nowrap transition-colors hover:bg-subtle focus-visible:bg-subtle focus-visible:outline-none';

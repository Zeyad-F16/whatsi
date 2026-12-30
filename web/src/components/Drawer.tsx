import { ArrowRight, X } from 'lucide-react';
import { motion } from 'motion/react';
import { useEffect, useRef, type ReactNode } from 'react';
import { IconButton } from './Button';
import { EASE } from './Motion';

/** لوحة جانبية عايمة، بتتحط جوه AnimatePresence عشان تقفل بحركة. dialog الأصلي بيتكفل بالـ focus وزرار Esc. */
export function Drawer({ title, onClose, onBack, children }: { title: string; onClose: () => void; onBack?: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    const before = document.documentElement.style.overflow;
    dialog.showModal();
    document.documentElement.style.overflow = 'hidden';
    return () => { dialog.close(); document.documentElement.style.overflow = before; };
  }, []);
  return (
    <dialog ref={ref} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }} 
      className="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none overflow-hidden bg-transparent text-ink backdrop:bg-transparent">
      <motion.div aria-hidden="true" onClick={onClose} className="absolute inset-0 bg-ink/30" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }} />
      <motion.div initial={{ opacity: 0, x: -48 }} animate={{ opacity: 1, x: 0, transition: { duration: 0.35, ease: EASE } }} exit={{ opacity: 0, x: -48, transition: { duration: 0.18 } }}
        className="absolute inset-y-0 end-0 flex w-full max-w-xl flex-col overflow-hidden safe-t safe-b bg-surface shadow-pop sm:inset-y-3 sm:end-3 sm:rounded-xl">
        <div className="flex h-16 shrink-0 items-center gap-2 px-4">
          {onBack && <IconButton label="رجوع للقايمة" onClick={onBack}><ArrowRight size={18} /></IconButton>}
          <p className={`min-w-0 flex-1 truncate text-base font-medium ${onBack ? '' : 'ps-2'}`}>{title}</p>
          <IconButton label="إغلاق" onClick={onClose}><X size={18} /></IconButton>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-4">{children}</div>
      </motion.div>
    </dialog>
  );
}

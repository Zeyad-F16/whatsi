import { X } from 'lucide-react';
import { motion } from 'motion/react';
import { useEffect, useRef, type ReactNode, type Ref } from 'react';
import { IconButton } from './Button';
import { EASE } from './Motion';

/** لوحة بتطلع من تحت على الموبايل والتابلت، بدل القايمة المنسدلة. بتتحط جوه AnimatePresence. */
export function Sheet({ title, onClose, role, panel, children }: { title: string; onClose: () => void; role?: string; panel?: Ref<HTMLDivElement>; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    const before = document.documentElement.style.overflow;
    dialog.showModal();
    document.documentElement.style.overflow = 'hidden';
    return () => { dialog.close(); document.documentElement.style.overflow = before; };
  }, []);
  return (
    <dialog ref={ref} aria-label={title} onCancel={(e) => { e.preventDefault(); e.stopPropagation(); onClose(); }}
      className="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none overflow-hidden bg-transparent text-ink backdrop:bg-transparent">
      <motion.div aria-hidden="true" onClick={onClose} className="absolute inset-0 bg-ink/30" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }} />
      <motion.div initial={{ y: '100%' }} animate={{ y: 0, transition: { duration: 0.3, ease: EASE } }} exit={{ y: '100%', transition: { duration: 0.18 } }}
        className="absolute inset-x-0 bottom-0 mx-auto flex max-h-[80dvh] w-full max-w-lg flex-col rounded-t-xl safe-b bg-surface shadow-pop">
        <div className="flex h-14 shrink-0 items-center gap-2 ps-5 pe-3">
          <p className="min-w-0 flex-1 truncate text-base font-medium">{title}</p>
          <IconButton label="إغلاق" onClick={onClose}><X size={18} /></IconButton>
        </div>
        <div ref={panel} role={role} aria-label={role && title} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-4">{children}</div>
      </motion.div>
    </dialog>
  );
}

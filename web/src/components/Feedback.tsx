import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from './Button';
import { GLIDE } from './Motion';

type Toast = { id: number; text: string; error?: boolean };
type Question = { title: string; text: string; confirm: string };
type Feedback = { toast: (text: string, error?: boolean) => void; ask: (question: Question) => Promise<boolean> };

const FeedbackContext = createContext<Feedback | null>(null);
let nextId = 1;

function ConfirmDialog({ question, onAnswer }: { question: Question; onAnswer: (yes: boolean) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current!.showModal(); }, []);
  return (
    <dialog ref={ref} role="alertdialog" aria-labelledby="ask-title" aria-describedby="ask-text" onCancel={(e) => { e.preventDefault(); onAnswer(false); }}
      onClick={(e) => { if (e.target === ref.current) onAnswer(false); }}
      className="m-auto w-[calc(100%-2rem)] max-w-sm animate-pop rounded-xl border border-line bg-surface text-ink shadow-pop">
      <div className="p-6">
        <h2 id="ask-title" className="text-lg font-medium">{question.title}</h2>
        <p id="ask-text" className="mt-2 text-muted">{question.text}</p>
        <div className="mt-6 grid grid-cols-2 gap-2">
          <Button variant="secondary" onClick={() => onAnswer(false)}>إلغاء</Button>
          <Button onClick={() => onAnswer(true)}>{question.confirm}</Button>
        </div>
      </div>
    </dialog>
  );
}

export function FeedbackProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [pending, setPending] = useState<{ question: Question; resolve: (yes: boolean) => void } | null>(null);
  // popover بيطلّع التنبيه فوق أي لوحة مفتوحة، وإلا بيستخبى وراها على الموبايل.
  const tray = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!toasts.length || !tray.current?.showPopover) return;
    if (tray.current.matches(':popover-open')) tray.current.hidePopover();
    tray.current.showPopover();
  }, [toasts.length]);
  const drop = useCallback((id: number) => setToasts((list) => list.filter((t) => t.id !== id)), []);
  const toast = useCallback((text: string, error = false) => {
    const id = nextId++;
    setToasts((list) => [...list.slice(-2), { id, text, error }]);
    window.setTimeout(() => drop(id), 6000);
  }, [drop]);
  const ask = useCallback((question: Question) => new Promise<boolean>((resolve) => setPending({ question, resolve })), []);

  return (
    <FeedbackContext value={{ toast, ask }}>
      {children}
      {pending && <ConfirmDialog question={pending.question} onAnswer={(yes) => { pending.resolve(yes); setPending(null); }} />}
      <div ref={tray} popover="manual" aria-live="polite" className="pointer-events-none fixed inset-x-4 top-auto bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-50 m-0 flex w-auto flex-col items-center gap-2 overflow-visible bg-transparent text-ink sm:inset-x-6 sm:items-start rail:bottom-6">
        <AnimatePresence mode="popLayout">{toasts.map((t) => (
          <motion.div key={t.id} layout initial={{ opacity: 0, y: 24, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, scale: 0.96 }} transition={GLIDE} className="pointer-events-auto flex w-full max-w-sm items-center gap-3 rounded-lg bg-ink py-2.5 ps-4 pe-2 text-on-action shadow-pop">
            {t.error ? <AlertCircle size={18} aria-hidden="true" /> : <CheckCircle2 size={18} aria-hidden="true" />}
            <p className="flex-1">{t.text}</p>
            <button type="button" aria-label="إغلاق التنبيه" onClick={() => drop(t.id)} className="flex size-8 pointer-coarse:size-11 items-center justify-center rounded-md transition-colors hover:bg-action-strong"><X size={16} /></button>
          </motion.div>
        ))}</AnimatePresence>
      </div>
    </FeedbackContext>
  );
}

export function useFeedback() {
  const value = useContext(FeedbackContext);
  if (!value) throw new Error('useFeedback outside FeedbackProvider');
  return value;
}

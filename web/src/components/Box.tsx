import { AlertCircle, ArrowLeft, RotateCw } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Tone } from '../lib/qc';
import { Button } from './Button';
import { Reveal } from './Motion';

export function Box({ title, note, action, className = '', order, children }: { title: string; note?: string; action?: ReactNode; className?: string; order?: number; children: ReactNode }) {
  return (
    <Reveal order={order} className={`min-w-0 ${className}`}>
    <section className="flex h-full flex-col rounded-lg bg-surface p-5 shadow-card sm:p-6">
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div>
          <h2 className="text-base font-medium">{title}</h2>
          {note && <p className="text-xs text-muted">{note}</p>}
        </div>
        {action}
      </div>
      <div className="mt-5 flex flex-1 flex-col">{children}</div>
    </section>
    </Reveal>
  );
}

const tones: Record<Tone, string> = {
  neutral: 'bg-subtle text-ink', good: 'bg-success-soft text-success', warning: 'bg-warning-soft text-warning', danger: 'bg-danger-soft text-danger',
};
export const Pill = ({ tone, children }: { tone: Tone; children: ReactNode }) =>
  <span className={`inline-flex h-6 items-center rounded-full px-2.5 text-xs font-medium whitespace-nowrap ${tones[tone]}`}>{children}</span>;

/** أول حرف من الاسم. */
export function Avatar({ name, className = 'size-9' }: { name: string; className?: string }) {
  const words = name.trim().split(/\s+/).filter((w) => /\p{L}/u.test(w));
  return <span aria-hidden="true" className={`flex shrink-0 items-center justify-center rounded-full bg-track text-sm font-medium text-ink ${className}`}>{words.length ? words[0][0] : '#'}</span>;
}

export const Skeleton = ({ className = '' }: { className?: string }) => <div className={`animate-loading rounded-md bg-track ${className}`} />;

export function Loading({ text, className = 'min-h-40' }: { text: string; className?: string }) {
  return <div role="status" className={`flex flex-1 flex-col ${className}`}><span className="sr-only">{text}</span><Skeleton className="flex-1" /></div>;
}

export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-3 py-8 text-center">
      <AlertCircle size={22} className="text-danger" aria-hidden="true" />
      <p className="max-w-xs">{message}</p>
      <Button variant="secondary" onClick={onRetry}><RotateCw size={15} aria-hidden="true" />تحميل تاني</Button>
    </div>
  );
}

export const Empty = ({ children }: { children: ReactNode }) => <p className="flex flex-1 items-center justify-center py-8 text-center text-muted">{children}</p>;

export function MoreButton({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return <button type="button" onClick={onClick} className="group -me-2 inline-flex h-9 items-center gap-1.5 pointer-coarse:h-11 rounded-full px-3 text-xs font-medium text-muted transition-colors hover:bg-subtle hover:text-ink">{children}<ArrowLeft size={14} aria-hidden="true" className="transition-transform duration-150 group-hover:-translate-x-0.5" /></button>;
}

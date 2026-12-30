import { animate, motion, useInView, useMotionValue, useTransform } from 'motion/react';
import { createContext, useContext, useEffect, useId, useRef, type ReactNode } from 'react';
import { num } from '../lib/format';

export const EASE = [0.22, 1, 0.36, 1] as const;
export const GLIDE = { type: 'spring', stiffness: 420, damping: 38 } as const;

// الرسوم اللي تحت بتستنى لحد ما القسم بتاعها يظهر، عشان حركتها تتشاف.
const SeenContext = createContext(true);
export const useSeen = () => useContext(SeenContext);

export function Reveal({ className, order = 0, children }: { className?: string; order?: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const visible = useInView(ref, { once: true });
  const seen = useInView(ref, { once: true, amount: 0.35 });
  return (
    <motion.div ref={ref} className={className} initial={{ opacity: 0, y: 14 }} animate={visible ? { opacity: 1, y: 0 } : undefined} transition={{ duration: 0.5, ease: EASE, delay: order * 0.05 }}>
      <SeenContext value={seen}>{children}</SeenContext>
    </motion.div>
  );
}

/** رقم بيعد من قيمته القديمة للجديدة. */
export function Num({ value }: { value: number }) {
  const seen = useSeen();
  const current = useMotionValue(0);
  const text = useTransform(current, (v) => num(Math.round(v)));
  useEffect(() => {
    if (!seen) return;
    const run = animate(current, value, { duration: 0.9, ease: EASE });
    return () => run.stop();
  }, [value, seen, current]);
  return <motion.span className="tabular-nums">{text}</motion.span>;
}

/** اختيار واحد من كام اختيار، والخلفية بتتزحلق للمختار. */
export function Segmented<T extends string>({ label, value, options, onChange, className = '' }: { label: string; value: T; options: readonly { value: T; label: string; extra?: ReactNode }[]; onChange: (value: T) => void; className?: string }) {
  const id = useId();
  return (
    <div role="group" aria-label={label} className={`rounded-full p-1 ${className}`}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}
          className={`relative h-9 pointer-coarse:h-11 rounded-full px-4 text-sm whitespace-nowrap transition-colors duration-150 ${o.value === value ? 'font-medium text-on-action' : 'text-muted hover:text-ink'}`}>
          {o.value === value && <motion.span layoutId={id} transition={GLIDE} className="absolute inset-0 rounded-full bg-action" />}
          <span className="relative">{o.label}{o.extra}</span>
        </button>
      ))}
    </div>
  );
}

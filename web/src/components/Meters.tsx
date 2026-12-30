import { AnimatePresence, motion } from 'motion/react';
import { useState, type PointerEvent, type ReactNode } from 'react';
import { num } from '../lib/format';
import { EASE, useSeen } from './Motion';

export function Bar({ share, className = 'h-2' }: { share: number; className?: string }) {
  const seen = useSeen();
  return (
    <span aria-hidden="true" className={`block overflow-hidden rounded-full bg-track ${className}`}>
      <motion.span className="block h-full rounded-full bg-mark" initial={{ width: '0%' }} animate={{ width: `${seen ? share * 100 : 0}%` }} transition={{ duration: 0.9, ease: EASE }} />
    </span>
  );
}

const TICKS = 45;
/** عداد نص دايرة، بيتملي من اليمين. */
export function Gauge({ share, children }: { share: number; children: ReactNode }) {
  const seen = useSeen();
  const filled = seen ? Math.round(share * TICKS) : 0;
  return (
    <div className="relative mx-auto w-full max-w-80">
      <svg viewBox="0 0 240 126" aria-hidden="true" className="w-full">
        {Array.from({ length: TICKS }, (_, i) => {
          const angle = (i / (TICKS - 1)) * Math.PI;
          const at = (r: number) => [120 + Math.cos(angle) * r, 120 - Math.sin(angle) * r];
          const [[x1, y1], [x2, y2]] = [at(94), at(114)];
          return (
            <motion.line key={i} x1={x1} y1={y1} x2={x2} y2={y2} stroke="var(--color-on-action)" strokeWidth={3} strokeLinecap="round"
              initial={{ opacity: 0.18 }} animate={{ opacity: i < filled ? 1 : 0.18 }} transition={{ duration: 0.25, delay: i * 0.018 }} />
          );
        })}
      </svg>
      <div className="absolute inset-x-0 bottom-0 text-center">{children}</div>
    </div>
  );
}

/** أعمدة صغيرة يوم بيوم. الأيام اللي جوه الفترة المختارة غامقة والباقي فاتح. */
export function Spark({ points, danger = false }: { points: { day: string; value: number; on: boolean }[]; danger?: boolean }) {
  const seen = useSeen();
  const most = Math.max(1, ...points.map((p) => p.value));
  return (
    <span aria-hidden="true" className={`flex h-12 w-28 items-end ${points.length > 10 ? 'gap-px' : 'gap-1.5'}`}>
      {points.map((p, i) => (
        <motion.span key={p.day} className={`min-h-1 flex-1 rounded-full ${!p.value ? 'bg-track' : !p.on ? 'bg-mark-3' : danger ? 'bg-mark-bad' : 'bg-mark'}`}
          initial={{ height: '0%' }} animate={{ height: `${seen ? (p.value / most) * 100 : 0}%` }} transition={{ duration: 0.7, ease: EASE, delay: i * 0.025 }} />
      ))}
    </span>
  );
}

export type Slice = { label: string; value: number; stroke: string; dot: string };
const R = 43;
const WIDTH = 7;
const ROUND = 2 * Math.PI * R;

/** الوقوف على جزء بيبرزه ويعرض رقمه في النص. */
export function Donut({ slices, unit, format, children }: { slices: Slice[]; unit?: string; format?: (value: number) => string; children: ReactNode }) {
  const seen = useSeen();
  const [active, setActive] = useState<number | null>(null);
  const total = slices.reduce((sum, s) => sum + s.value, 0);
  const gap = slices.filter((s) => s.value > 0).length > 1 ? WIDTH + 2.5 : 0;
  const percent = (v: number) => (total ? Math.round((v / total) * 100) : 0);
  const hovered = active === null ? null : slices[active];
  // باللمس الضغطة بتبرز الجزء، والضغطة التانية بترجّع الإجمالي.
  const point = (i: number) => ({
    onPointerEnter: (e: PointerEvent) => { if (e.pointerType === 'mouse') setActive(i); },
    onPointerLeave: (e: PointerEvent) => { if (e.pointerType === 'mouse') setActive(null); },
    onPointerUp: (e: PointerEvent) => { if (e.pointerType !== 'mouse') setActive((now) => (now === i ? null : i)); },
  });
  let at = 0;
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-6">
      <div className="relative size-48 shrink-0">
        <svg viewBox="0 0 100 100" aria-hidden="true" className="size-full -rotate-90">
          {!total && <circle cx="50" cy="50" r={R} fill="none" stroke="var(--color-track)" strokeWidth={WIDTH} />}
          {slices.map((s, i) => {
            const length = total ? (s.value / total) * ROUND : 0;
            const visible = Math.max(0.01, length - gap);
            const offset = -(at + (length - visible) / 2);
            at += length;
            return (
              <motion.circle key={s.label} cx="50" cy="50" r={R} fill="none" stroke={s.stroke} strokeLinecap="round" {...point(i)}
                initial={{ strokeDasharray: `0.01 ${ROUND}`, strokeDashoffset: 0, strokeWidth: WIDTH, opacity: 0 }}
                animate={{ strokeDasharray: `${seen ? visible : 0.01} ${ROUND}`, strokeDashoffset: seen ? offset : 0, strokeWidth: active === i ? WIDTH + 3 : WIDTH, opacity: !seen || !s.value ? 0 : active === null || active === i ? 1 : 0.35 }}
                transition={{ duration: 1, ease: EASE, strokeWidth: { duration: 0.2 }, opacity: { duration: 0.2 } }} />
            );
          })}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-center">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div key={active ?? 'all'} className="flex flex-col" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.12 }}>
              {hovered ? <><span className="text-xl font-medium tabular-nums">{percent(hovered.value)}%</span><span className="text-xs text-muted">{format ? format(hovered.value) : `${num(hovered.value)} ${unit}`}</span></> : children}
            </motion.div>
          </AnimatePresence>
        </div>
      </div>
      <ul className={`grid w-full gap-x-2 ${format ? '' : 'grid-cols-2'}`}>
        {slices.map((s, i) => (
          <li key={s.label} {...point(i)} className={`flex items-center gap-2 rounded-md px-2.5 py-2 transition-colors duration-150 ${active === i ? 'bg-subtle' : ''}`}>
            <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${s.dot}`} />
            <span className="flex-1 whitespace-nowrap text-muted">{s.label}</span>
            <span className="font-medium whitespace-nowrap tabular-nums">{(format ?? num)(s.value)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const RING = 2 * Math.PI * 17;
/** الدرجة جوه دايرة صغيرة، بنفس ألوان الرسوم: أسود كويس، رمادي متوسط، أحمر ضعيف. مع label بتبقى نسبة عادية من غير حكم بالألوان. */
export function ScoreRing({ score, large = false, label }: { score: number | null; large?: boolean; label?: string }) {
  const stroke = score === null ? 'var(--color-track)' : label || score >= 65 ? 'var(--color-mark)' : score >= 45 ? 'var(--color-mark-2)' : 'var(--color-mark-bad)';
  return (
    <span className={`relative flex shrink-0 items-center justify-center font-medium tabular-nums ${large ? 'size-16 text-lg' : 'size-10 text-xs'}`}>
      <svg viewBox="0 0 40 40" aria-hidden="true" className="absolute inset-0 -rotate-90">
        <circle cx="20" cy="20" r="17" fill="none" stroke="var(--color-track)" strokeWidth="3" />
        {score !== null && score > 0 && <motion.circle cx="20" cy="20" r="17" fill="none" stroke={stroke} strokeWidth="3" strokeLinecap="round" initial={{ strokeDasharray: `0 ${RING}` }} animate={{ strokeDasharray: `${(score / 100) * RING} ${RING}` }} transition={{ duration: 0.8, ease: EASE }} />}
      </svg>
      <span className="sr-only">{label ?? 'التقييم'} </span>{score ?? '—'}{label && score !== null && '%'}
    </span>
  );
}

/** المراحل اللي الشات عداها من كل المراحل. */
export function Steps({ at, of }: { at: number; of: number }) {
  return (
    <span aria-hidden="true" className="flex gap-1">
      {Array.from({ length: of }, (_, i) => (
        <span key={i} className="h-1.5 flex-1 overflow-hidden rounded-full bg-track">
          {i < at && <motion.span className="block h-full rounded-full bg-mark" initial={{ width: '0%' }} animate={{ width: '100%' }} transition={{ duration: 0.25, delay: 0.15 + i * 0.06 }} />}
        </span>
      ))}
    </span>
  );
}

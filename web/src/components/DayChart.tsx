import { AnimatePresence, motion } from 'motion/react';
import { useId, useRef, useState, type PointerEvent } from 'react';
import { chatsCount, dayLong, dayName, num } from '../lib/format';
import { band } from '../lib/qc';
import { useSize } from '../lib/useSize';
import { EASE, GLIDE, useSeen } from './Motion';

export type DayPoint = { day: string; score: number | null; chats: number; good: number; mid: number; weak: number; details?: [string, string][] };
type Point = { x: number; y: number };

/** منحنى ناعم مبيعديش قيم النقط (monotone cubic)، فمبيرسمش قمة مش موجودة في البيانات. */
function smooth(p: Point[]) {
  if (p.length < 2) return '';
  const slope = p.slice(1).map((q, i) => (q.y - p[i].y) / (q.x - p[i].x));
  const tangent = p.map((_, i) => {
    if (i === 0) return slope[0];
    if (i === p.length - 1) return slope[i - 1];
    const [a, b] = [slope[i - 1], slope[i]];
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  });
  return p.slice(1).reduce((path, q, i) => {
    const h = (q.x - p[i].x) / 3;
    return `${path}C${p[i].x + h},${p[i].y + tangent[i] * h} ${q.x - h},${q.y - tangent[i + 1] * h} ${q.x},${q.y}`;
  }, `M${p[0].x},${p[0].y}`);
}

const LEGEND = [
  { key: 'good', label: '65 أو أكتر', className: 'bg-mark' },
  { key: 'mid', label: 'من 45 لـ 64', className: 'bg-mark-3' },
  { key: 'weak', label: 'أقل من 45', className: 'bg-mark-bad' },
] as const;

const PARTS = [['good', 'var(--color-mark)'], ['mid', 'var(--color-mark-3)'], ['weak', 'var(--color-mark-bad)']] as const;
const GROW = { duration: 0.7, ease: EASE };

export function DayChart({ days, from, to, mode, onOpen, empty = 'مفيش شاتات' }: { empty?: string; days: DayPoint[]; from: string; to: string; mode: 'score' | 'chats'; onOpen: (day: string) => void }) {
  const [ref, { width, height }] = useSize<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const [touch, setTouch] = useState(false);
  const wasActive = useRef<number | null>(null);
  const seen = useSeen();
  const id = useId();
  const step = width / days.length;
  const x = (i: number) => width - (i + 0.5) * step;
  const most = Math.max(1, ...days.map((d) => d.good + d.mid + d.weak));
  const top = mode === 'score' ? 100 : Math.ceil(most / 4) * 4;
  const y = (v: number) => height - (v / top) * height;
  const inRange = (d: DayPoint) => d.day >= from && d.day <= to;
  const partial = days.some((d) => !inRange(d));
  const compact = days.length > 10;
  // من الأقدم للأحدث، فالخط بيترسم من اليمين للشمال زي القراية.
  const points = days.map((d, i) => ({ d, i, x: x(i), y: y(d.score ?? 0) })).filter((p) => p.d.score !== null);
  const line = smooth(points);
  const last = points.at(-1);
  const tip = active === null ? null : days[active];
  const spot = points.find((p) => p.i === active);
  const ready = width > 0 && seen;
  // باللمس: أول ضغطة أو سحبة بتوري رقم اليوم، والضغطة التانية على نفس اليوم بتفتحه.
  const read = (e: PointerEvent<HTMLElement>) => {
    if (e.pointerType === 'mouse') return;
    const at = Math.floor((e.currentTarget.getBoundingClientRect().right - e.clientX) / step);
    if (days[at]) setActive(at);
  };

  return (
    <div className="flex flex-1 flex-col">
      <div className="grid min-h-64 flex-1 grid-cols-[1.75rem_1fr] gap-x-3 pt-6">
        <div aria-hidden="true" className="relative text-xs text-muted tabular-nums">
          {[1, 0.5, 0].map((f) => <span key={f} className="absolute start-0 -translate-y-1/2" style={{ top: `${(1 - f) * 100}%` }}>{top * f}</span>)}
        </div>
        <div ref={ref} className="relative min-h-64 touch-pan-y" onPointerLeave={(e) => e.pointerType === 'mouse' && setActive(null)} onPointerMove={read}
          onPointerDownCapture={(e) => { wasActive.current = active; setTouch(e.pointerType !== 'mouse'); read(e); }}>
          {ready && (
            <svg aria-hidden="true" width={width} height={height} className="absolute inset-0 overflow-visible">
              <defs>
                <linearGradient id={`${id}-fade`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor="var(--color-mark)" stopOpacity="0.12" /><stop offset="1" stopColor="var(--color-mark)" stopOpacity="0" />
                </linearGradient>
              </defs>
              {[0, 0.5, 1].map((f) => <line key={f} x1={0} x2={width} y1={height * f} y2={height * f} stroke="var(--color-line)" />)}
              <AnimatePresence>
                {active !== null && (mode === 'chats'
                  ? <motion.rect key="band" y={0} width={step} height={height} rx={Math.min(12, step / 3)} fill="var(--color-subtle)" initial={{ opacity: 0, attrX: x(active) - step / 2 }} animate={{ opacity: 1, attrX: x(active) - step / 2 }} exit={{ opacity: 0 }} transition={GLIDE} />
                  : <motion.line key="cross" y1={0} y2={height} stroke="var(--color-mark-3)" initial={{ opacity: 0, x1: x(active), x2: x(active) }} animate={{ opacity: 1, x1: x(active), x2: x(active) }} exit={{ opacity: 0 }} transition={GLIDE} />)}
              </AnimatePresence>
              {/* key بعدد النقط: نفس العدد الخط بيتحرك لمكانه الجديد، وعدد مختلف بيترسم من الأول. */}
              {mode === 'score' && last && (
                <g key={points.map((p) => p.i).join()}>
                  {points.length > 1 && (
                    <>
                      <motion.path fill={`url(#${id}-fade)`} initial={{ opacity: 0, d: `${line}L${last.x},${height}L${points[0].x},${height}Z` }} animate={{ opacity: 1, d: `${line}L${last.x},${height}L${points[0].x},${height}Z` }} transition={{ ...GROW, opacity: { duration: 0.8, delay: 0.6 } }} />
                      <motion.path fill="none" stroke="var(--color-mark)" strokeWidth={2.5} strokeLinecap="round" initial={{ pathLength: 0, d: line }} animate={{ pathLength: 1, d: line }} transition={{ ...GROW, pathLength: { duration: 1.3, ease: [0.65, 0, 0.35, 1] } }} />
                    </>
                  )}
                  {points.filter((p) => !compact || p === last).map((p) => (
                    <motion.circle key={p.d.day} strokeWidth={2.5} stroke="var(--color-mark)" fill={inRange(p.d) ? 'var(--color-mark)' : 'var(--color-surface)'}
                      initial={{ r: 0, cx: p.x, cy: p.y }} animate={{ r: 4, cx: p.x, cy: p.y }} transition={{ ...GROW, r: { type: 'spring', stiffness: 500, damping: 22, delay: 0.15 + (p.i / days.length) * 1.1 } }} />
                  ))}
                  <motion.text textAnchor="middle" className="fill-ink text-sm font-medium tabular-nums" initial={{ opacity: 0, attrX: last.x, attrY: last.y - 16 }} animate={{ opacity: active === null ? 1 : 0, attrX: last.x, attrY: last.y - 16 }} transition={{ ...GROW, opacity: { duration: 0.2, delay: active === null ? 1.2 : 0 } }}>{last.d.score}</motion.text>
                  <AnimatePresence>
                    {spot && <motion.circle key="spot" fill="var(--color-mark)" stroke="var(--color-surface)" strokeWidth={3} initial={{ r: 0, cx: spot.x, cy: spot.y }} animate={{ r: 8, cx: spot.x, cy: spot.y }} exit={{ r: 0 }} transition={GLIDE} />}
                  </AnimatePresence>
                </g>
              )}
              {mode === 'chats' && days.map((d, i) => {
                const w = Math.min(40, step * 0.5);
                const h = height - y(d.good + d.mid + d.weak);
                const grow = { ...GROW, delay: (i / days.length) * 0.35 };
                let base = height;
                return (
                  <g key={d.day} opacity={!inRange(d) ? 0.35 : active !== null && active !== i ? 0.5 : 1} className="transition-opacity duration-150">
                    <clipPath id={`${id}-${d.day}`}><motion.rect x={x(i) - w / 2} width={w} rx={Math.min(10, w / 2)} initial={{ attrY: height, height: 0 }} animate={{ attrY: height - h, height: h }} transition={grow} /></clipPath>
                    <g clipPath={`url(#${id}-${d.day})`}>
                      {PARTS.map(([key, fill]) => {
                        const part = (d[key] / top) * height;
                        base -= part;
                        return <motion.rect key={key} x={x(i) - w / 2} width={w} fill={fill} initial={false} animate={{ attrY: base, height: Math.max(0, part - 2) }} transition={GROW} />;
                      })}
                    </g>
                  </g>
                );
              })}
            </svg>
          )}
          <div className="absolute inset-0 flex">
            {days.map((d, i) => (
              <button key={d.day} type="button" disabled={!d.chats} onClick={(e) => { if (!touch || e.detail === 0 || wasActive.current === i) onOpen(d.day); }} onPointerEnter={(e) => e.pointerType === 'mouse' && setActive(i)} onFocus={() => setActive(i)} onBlur={() => setActive(null)}
                aria-label={`${dayLong(d.day)}: ${d.score === null ? 'مفيش تقييم' : `${d.score} من 100`}، ${chatsCount(d.chats)}`} className="min-w-0 flex-1 rounded-md" />
            ))}
          </div>
          <AnimatePresence>
            {tip && active !== null && (
              <motion.div key="tip" className="pointer-events-none absolute left-0 z-10" initial={{ opacity: 0, x: x(active) }} animate={{ opacity: 1, x: x(active) }} exit={{ opacity: 0 }} transition={{ ...GLIDE, opacity: { duration: 0.15 } }}
                style={mode === 'score' && (tip.score ?? 100) < 55 ? { top: 0 } : { bottom: 12 }}>
                <div className={`min-w-44 rounded-md bg-ink px-4 py-3 text-xs whitespace-nowrap text-on-action shadow-pop transition-transform duration-200 ${x(active) > width / 2 ? '-translate-x-[calc(100%+16px)]' : 'translate-x-4'}`}>
                  <p className="text-on-action-muted">{dayLong(tip.day)}</p>
                  {tip.chats === 0 && tip.score === null ? <p className="mt-1.5">{empty}</p> : (
                    <>
                      <p className="mt-1 flex items-baseline gap-2"><span className="text-lg font-medium tabular-nums">{mode === 'chats' ? num(tip.chats) : tip.score ?? '—'}</span>{mode === 'chats' ? 'شات' : band(tip.score).label}</p>
                      <dl className="mt-1.5 grid grid-cols-[1fr_auto] gap-x-6 gap-y-1 tabular-nums">
                        {mode === 'score' ? <><dt>الشاتات</dt><dd>{num(tip.chats)}</dd>{tip.details?.map(([label, value]) => <div key={label} className="contents"><dt>{label}</dt><dd>{value}</dd></div>)}</> : (
                          <><dt>متوسط التقييم</dt><dd>{tip.score ?? '—'}</dd>{LEGEND.map((l) => <div key={l.key} className="contents"><dt>{l.label}</dt><dd>{num(tip[l.key])}</dd></div>)}</>
                        )}
                      </dl>
                      {touch && tip.chats > 0 && <p className="mt-2 text-on-action-muted">اضغط تاني تفتح اليوم</p>}
                    </>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
      <div aria-hidden="true" className="mt-4 flex ps-10 text-xs text-muted">
        {days.map((d, i) => (
          <span key={d.day} className={`min-w-0 flex-1 text-center whitespace-nowrap transition-colors duration-150 ${i === active || (partial && active === null && inRange(d)) ? 'font-medium text-ink' : ''}`}>
            {compact ? (i % 5 === 0 ? Number(d.day.slice(8)) : '') : <><span className="hidden sm:inline">ال</span>{dayName(d.day).replace(/^ال/, '')}</>}
          </span>
        ))}
      </div>
      {/* مكانها محجوز في الحالتين عشان الصفحة متتحركش مع التبديل. */}
      <ul aria-hidden={mode === 'score'} className={`mt-4 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted transition-opacity duration-200 ${mode === 'score' ? 'opacity-0' : ''}`}>
        {LEGEND.map((l) => <li key={l.key} className="flex items-center gap-2"><span className={`size-2 rounded-full ${l.className}`} />تقييم {l.label}</li>)}
      </ul>
    </div>
  );
}

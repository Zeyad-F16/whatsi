import { AnimatePresence, motion } from 'motion/react';
import { useState, type PointerEvent } from 'react';
import { brief, hourShort, isJudged, sent, span, type AttendanceRep, type Day } from '../lib/attendance';
import { EASE, GLIDE, useSeen } from './Motion';

type Range = { from: number; to: number };
type Part = { from: number; to: number; fill: string; title: string; text: string; thin: boolean };
const WHAT = { work: 'شغال', slack: 'ساكت وطلاب مستنيين', quiet: 'ساكت ومحدش مستني', before: 'قبل أول رسالة', after: 'بعد آخر رسالة', none: 'مفيش ولا رسالة' };

/** محور واحد لكل الصفوف: من أول شيفت لآخر شيفت، وبيوسع لو حد اشتغل بره مواعيده. */
export function stripRange(rows: { rep: AttendanceRep; day: Day }[]): Range {
  const from = rows.flatMap(({ rep, day }) => [rep.schedule.startMin, ...day.outsideSessions.map((x) => x.fromMin)]);
  const to = rows.flatMap(({ rep, day }) => [rep.schedule.endMin, ...day.outsideSessions.map((x) => x.toMin)]);
  return { from: Math.floor(Math.min(...from) / 60) * 60, to: Math.ceil(Math.max(...to) / 60) * 60 };
}

export function StripScale({ range }: { range: Range }) {
  const step = Math.ceil((range.to - range.from) / 60 / 6);
  const hours = Array.from({ length: Math.floor((range.to - range.from) / 60 / step) + 1 }, (_, i) => range.from / 60 + i * step);
  return (
    <div aria-hidden="true" className="relative h-5 text-xs text-muted">
      {hours.map((h, i) => <span key={h} className={`absolute whitespace-nowrap ${i === 0 ? '' : h * 60 === range.to ? '' : 'translate-x-1/2'}`} style={h * 60 === range.to && i ? { insetInlineEnd: 0 } : { insetInlineStart: `${((h * 60 - range.from) / (range.to - range.from)) * 100}%` }}>{hourShort(h)}</span>)}
    </div>
  );
}

/** يوم السيلز دقيقة بدقيقة، من اليمين للشمال. */
export function DayStrip({ rep, day, range, order = 0 }: { rep: AttendanceRep; day: Day; range: Range; order?: number }) {
  const seen = useSeen();
  const [active, setActive] = useState<number | null>(null);
  const size = range.to - range.from;
  const at = (min: number) => ((min - range.from) / size) * 100;
  const late = isJudged(day) && day.lateMin > 0;
  const parts: Part[] = [
    ...day.shiftTimeline.map((x) => ({
      from: x.fromMin, to: x.toMin, title: span(x), text: `${WHAT[x.type]} ${brief(x.minutes)}${x.msgs ? `، ${sent(x)}` : ''}`, thin: x.type === 'work',
      fill: x.type === 'work' ? 'bg-mark' : x.type === 'slack' ? 'bg-mark-bad' : (x.type === 'before' && late) || (x.type === 'none' && day.absent) ? 'bg-mark-bad/25' : '',
    })),
    ...day.outsideSessions.map((x) => ({ from: x.fromMin, to: x.toMin, title: span(x), text: `بره مواعيده ${brief(x.minutes)}، ${sent(x)}`, thin: true, fill: 'bg-mark-2' })),
  ];
  const move = (e: PointerEvent<HTMLElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const min = range.from + ((box.right - e.clientX) / box.width) * size;
    const near = (6 / box.width) * size;
    // فترات الشغل رفيعة جدًا، فالقريب منها بيتحسب عليها.
    let hit = parts.findIndex((p) => p.thin && min >= p.from - near && min <= p.to + near);
    if (hit < 0) hit = parts.findIndex((p) => min >= p.from && min < p.to);
    setActive(hit < 0 ? null : hit);
  };
  const tip = active === null ? null : parts[active];
  const middle = tip ? Math.min(88, Math.max(12, at((tip.from + tip.to) / 2))) : 0;
  return (
    <span aria-hidden="true" className="relative block h-7" onPointerDown={(e) => !e.currentTarget.closest('button') && move(e)} onPointerMove={(e) => e.pointerType === 'mouse' && move(e)} onPointerLeave={(e) => e.pointerType === 'mouse' && setActive(null)}>
      <span className="absolute inset-x-0 top-1/2 h-px bg-line" />
      <motion.span className="absolute inset-0" initial={{ clipPath: 'inset(0 0 0 100%)' }} animate={seen ? { clipPath: 'inset(0 0 0 0%)' } : undefined} transition={{ duration: 0.9, ease: EASE, delay: Math.min(order, 10) * 0.04 }}>
        {day.isWorkDay && <span className="absolute inset-y-0 rounded-sm bg-track" style={{ insetInlineStart: `${at(rep.schedule.startMin)}%`, width: `${at(rep.schedule.endMin) - at(rep.schedule.startMin)}%` }} />}
        {parts.map((p, i) => p.fill && (
          <span key={`${p.from}-${p.fill}`} className={`absolute inset-y-0 rounded-sm transition-opacity duration-150 ${p.thin ? 'min-w-1' : ''} ${p.fill} ${active === null || active === i ? '' : 'opacity-40'}`} style={{ insetInlineStart: `${at(p.from)}%`, width: `${at(p.to) - at(p.from)}%` }} />
        ))}
      </motion.span>
      <AnimatePresence>
        {tip && (
          <motion.span className="pointer-events-none absolute bottom-full z-20 mb-1.5 translate-x-1/2 rounded-md bg-action px-3 py-2 text-start whitespace-nowrap text-on-action shadow-pop"
            initial={{ opacity: 0, insetInlineStart: `${middle}%` }} animate={{ opacity: 1, insetInlineStart: `${middle}%` }} exit={{ opacity: 0 }} transition={{ ...GLIDE, opacity: { duration: 0.12 } }}>
            <span className="block text-xs text-on-action-muted">{tip.title}</span>{tip.text}
          </motion.span>
        )}
      </AnimatePresence>
    </span>
  );
}

export function StripLegend() {
  return (
    <ul className="mt-5 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted">
      {[['bg-mark', 'شغال'], ['bg-mark-bad', 'تكاسل'], ['bg-mark-bad/25', 'تأخير أو غياب'], ['bg-track', 'ساكت ومحدش مستني'], ['bg-mark-2', 'بره مواعيده']].map(([dot, label]) => <li key={label} className="flex items-center gap-2"><span className={`size-2 rounded-full ${dot}`} />{label}</li>)}
    </ul>
  );
}

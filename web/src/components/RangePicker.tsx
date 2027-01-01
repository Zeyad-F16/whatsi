import { ChevronLeft, ChevronRight } from 'lucide-react';
import { AnimatePresence } from 'motion/react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { MAX_RANGE_DAYS, rangeDays, rangeLabel } from '../lib/filters';
import { cairoDay, shiftDay } from '../lib/format';
import { useMedia } from '../lib/useMedia';
import { Button, IconButton } from './Button';
import { Sheet } from './Sheet';

const monthName = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: 'UTC', month: 'long', year: 'numeric' });
const fullDay = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
// الأسبوع في مصر بيبدأ السبت.
const WEEK = ['س', 'ح', 'ن', 'ث', 'ر', 'خ', 'ج'];
const noon = (day: string) => new Date(`${day}T12:00:00Z`);
const monthOf = (day: string) => `${day.slice(0, 7)}-01`;
function shiftMonth(first: string, by: number) {
  const date = noon(first);
  date.setUTCMonth(date.getUTCMonth() + by, 1);
  return date.toISOString().slice(0, 10);
}

type Range = { from: string; to: string };

/** تقويم شهر: أول ضغطة أول يوم، والتانية آخر يوم. */
function Calendar({ value, onApply }: { value: Range | null; onApply: (range: Range) => void }) {
  const today = cairoDay();
  const [from, setFrom] = useState<string | null>(value?.from ?? null);
  const [to, setTo] = useState<string | null>(value?.to ?? null);
  const [hover, setHover] = useState<string | null>(null);
  const [month, setMonth] = useState(monthOf(value?.to ?? today));

  const first = noon(month);
  const lead = (first.getUTCDay() + 1) % 7;
  const count = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const cells = [...Array.from({ length: lead }, () => null), ...Array.from({ length: count }, (_, i) => shiftDay(month, i))];

  // وإنت بتختار آخر يوم، الأيام اللي أبعد من أقصى فترة بتتقفل.
  const picking = from !== null && to === null;
  const blocked = (day: string) => day > today || (picking && Math.abs(rangeDays(day < from! ? { from: day, to: from! } : { from: from!, to: day })) > MAX_RANGE_DAYS);
  const end = to ?? (picking ? hover : null);
  const [lo, hi] = from && end ? (from <= end ? [from, end] : [end, from]) : [from, from];

  const pick = (day: string) => {
    if (!picking) { setFrom(day); setTo(null); return; }
    if (day < from!) { setTo(from); setFrom(day); } else setTo(day);
  };
  const chosen = from ? { from: lo!, to: hi! } : null;
  const status = !from ? 'اختار أول يوم' : picking ? 'اختار آخر يوم، أو اعرض اليوم ده بس' : `${rangeLabel(chosen!)}، ${rangeDays(chosen!)} ${rangeDays(chosen!) <= 10 ? 'أيام' : 'يوم'}`;

  return (
    <div className="w-full">
      <div className="flex items-center gap-1 pb-2">
        <IconButton label="الشهر اللي فات" onClick={() => setMonth(shiftMonth(month, -1))}><ChevronRight size={18} /></IconButton>
        <p aria-live="polite" className="flex-1 text-center font-medium">{monthName.format(first)}</p>
        <IconButton label="الشهر الجاي" disabled={month >= monthOf(today)} className="disabled:opacity-30 disabled:hover:bg-transparent" onClick={() => setMonth(shiftMonth(month, 1))}><ChevronLeft size={18} /></IconButton>
      </div>
      <div className="grid grid-cols-7 text-center text-xs text-muted" aria-hidden="true">
        {WEEK.map((d) => <span key={d} className="py-1.5">{d}</span>)}
      </div>
      <div role="grid" aria-label={monthName.format(first)} className="grid grid-cols-7 gap-y-1" onPointerLeave={() => setHover(null)}>
        {cells.map((day, i) => {
          if (!day) return <span key={`e${i}`} />;
          const off = blocked(day);
          const edge = day === lo || day === hi;
          const inside = lo && hi && day > lo && day < hi;
          // الشريط الرمادي بيوصل بين أول وآخر يوم، من غير ما يطلع بره الأسبوع.
          const band = lo && hi && lo !== hi && day >= lo && day <= hi;
          const col = i % 7;
          return (
            <div key={day} className={`flex h-10 pointer-coarse:h-11 items-center justify-center ${band ? 'bg-subtle' : ''} ${band && (day === lo || col === 0) ? 'rounded-s-full' : ''} ${band && (day === hi || col === 6) ? 'rounded-e-full' : ''}`}>
              <button type="button" disabled={off} aria-pressed={Boolean(edge || inside)} aria-label={fullDay.format(noon(day))}
                onClick={() => pick(day)} onPointerEnter={() => setHover(day)} onFocus={() => setHover(day)}
                className={`size-10 pointer-coarse:size-11 rounded-full text-sm tabular-nums transition-colors duration-150 disabled:text-mark-3 ${edge ? 'bg-action font-medium text-on-action' : off ? '' : 'hover:bg-line'} ${day === today && !edge ? 'font-semibold underline underline-offset-4' : ''}`}>
                {Number(day.slice(8))}
              </button>
            </div>
          );
        })}
      </div>
      <p aria-live="polite" className="mt-3 min-h-5 text-sm text-muted">{status}</p>
      <Button className="mt-3 w-full" disabled={!chosen} onClick={() => chosen && onApply(chosen)}>عرض الفترة</Button>
    </div>
  );
}

/** اختيار فترة بالتاريخ: لوحة جنب الزرار على الكمبيوتر، ومن تحت على الموبايل. الأب لازم يبقى relative. */
export function RangePicker({ open, value, onClose, onApply, align = 'end-0' }: { open: boolean; value: Range | null; onClose: () => void; onApply: (range: Range) => void; align?: string }) {
  const phone = useMedia('(width < 40rem), (height < 32rem) and (hover: none)');
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open || phone) return;
    panel.current?.querySelector<HTMLElement>('[aria-pressed="true"], button:not(:disabled)')?.focus();
    const outside = (e: PointerEvent) => {
      // الزرار اللي بيفتحها بيقفلها بنفسه.
      if (!panel.current?.parentElement?.contains(e.target as Node)) onClose();
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open, phone, onClose]);
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } };
  const apply = (range: Range) => { onApply(range); onClose(); };

  return (
    <>
      <AnimatePresence>{open && phone && <Sheet title="اختار الفترة" onClose={onClose}><div className="px-3"><Calendar value={value} onApply={apply} /></div></Sheet>}</AnimatePresence>
      {open && !phone && (
        <div ref={panel} role="dialog" aria-label="اختار الفترة" onKeyDown={onKey} className={`absolute top-full z-20 mt-2 w-80 animate-pop rounded-xl bg-surface p-4 shadow-pop ${align}`}>
          <Calendar value={value} onApply={apply} />
        </div>
      )}
    </>
  );
}

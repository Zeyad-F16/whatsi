import { ArrowRight } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useState, type ReactNode } from 'react';
import { Box, Empty, LoadError, MoreButton, Pill, Skeleton } from '../components/Box';
import { Button, IconButton } from '../components/Button';
import { DayStrip, StripLegend, StripScale, stripRange } from '../components/DayStrip';
import { Drawer } from '../components/Drawer';
import { Filters } from '../components/Filters';
import { Bar, Donut, Gauge } from '../components/Meters';
import { EASE, Num, Reveal, useSeen } from '../components/Motion';
import { OfflineNotice } from '../components/Notices';
import { brief, dayState, daysCount, has, isCut, isJudged, minutes, sent, span, type Attendance as Data, type AttendanceRep, type Day } from '../lib/attendance';
import { periodRange, rangeLabel, useFilters } from '../lib/filters';
import { count, dayLong, dayName, dayShort, num } from '../lib/format';
import { useApi } from '../lib/useApi';
import { useHeld } from '../lib/useHeld';
import { useLive } from '../lib/useLive';

type Row = { rep: AttendanceRep; day: Day };
type Policy = Data['policy'];
type Kind = { key: string; title: string; hint: (p: Policy) => string; minutes?: (d: Day) => number };
const PAGE = 14;

const CUTS: Kind[] = [
  { key: 'late', title: 'تأخير', hint: (p) => `أول رسالة بعد ميعاده بأكتر من ${minutes(p.graceMin)}`, minutes: (d) => d.lateMin },
  { key: 'slack', title: 'تكاسل', hint: (p) => `ساكت ${minutes(p.idleGapMin)} أو أكتر وطالب مستني`, minutes: (d) => d.slackMin },
  { key: 'absent', title: 'غياب', hint: () => 'يوم شغل من غير ولا رسالة' },
];
const EXTRAS: Kind[] = [
  { key: 'bonus', title: 'بونص', hint: () => 'شغل قبل ميعاده', minutes: (d) => d.earlyStartMin },
  { key: 'overtime', title: 'أوفر تايم', hint: () => 'شغل بعد ميعاده أو يوم إجازته', minutes: (d) => d.overtimeMin },
];
const EARLY: Kind = { key: 'early_leave', title: 'مشي بدري', hint: () => 'آخر رسالة قبل نهاية الشيفت، من غير خصم', minutes: (d) => d.earlyLeaveMin };
const KINDS = [...CUTS, EARLY, ...EXTRAS];

const sum = (rows: Row[], pick: (d: Day) => number) => rows.reduce((total, r) => total + pick(r.day), 0);
const hoursOf = (rep: AttendanceRep) => `من ${rep.schedule.startLabel} لـ ${rep.schedule.endLabel}`;
const offOf = (rep: AttendanceRep) => (rep.schedule.offDays.length ? `إجازة ${rep.schedule.offDays.join(' و')}` : 'من غير إجازة');

/* ————— فوق: الالتزام والحساب والوقت ————— */

function CleanCard({ rows }: { rows: Row[] }) {
  const judged = rows.filter((r) => isJudged(r.day));
  const clean = judged.filter((r) => !isCut(r.day)).length;
  const share = judged.length ? clean / judged.length : 0;
  return (
    <section className="flex h-full flex-col rounded-lg bg-action p-5 text-on-action shadow-card sm:p-6">
      <h2 className="text-base font-medium">أيام من غير خصم</h2>
      <div className="my-auto py-6">
        <Gauge share={share}><span className="block text-3xl font-medium">{judged.length ? <><Num value={Math.round(share * 100)} />%</> : '—'}</span></Gauge>
        <p className="mt-5 text-center text-base font-medium">{judged.length ? `${num(clean)} من ${daysCount(judged.length)} شغل` : 'مفيش شيفت بدأ لسه'}</p>
        <p className="text-center text-on-action-muted">{judged.length ? 'من غير تأخير أو تكاسل أو غياب' : 'اختار «امبارح» أو فترة أطول'}</p>
      </div>
    </section>
  );
}

function Ledger({ rows, policy, active, onPick }: { rows: Row[]; policy: Policy; active: string | null; onPick: (key: string) => void }) {
  const total = Math.max(1, rows.filter((r) => isJudged(r.day)).length);
  const group = (title: string, kinds: Kind[]) => (
    <div>
      <h3 className="mb-1 text-xs text-muted">{title}</h3>
      <ul className="-mx-3 space-y-1">
        {kinds.map((k) => {
          const own = rows.filter((r) => has(r.day, k.key));
          return (
            <li key={k.key}>
              <button type="button" disabled={!own.length && active !== k.key} aria-pressed={active === k.key} onClick={() => onPick(k.key)} className={`block w-full rounded-md px-3 py-2 text-start transition-colors ${active === k.key ? 'bg-track' : 'enabled:hover:bg-subtle'}`}>
                <span className="flex justify-between gap-3"><span className="font-medium">{k.title}</span><span className={own.length ? 'tabular-nums' : 'text-muted'}>{own.length ? `${daysCount(own.length)}${k.minutes ? `، ${brief(sum(own, k.minutes))}` : ''}` : 'مفيش'}</span></span>
                <span className="mb-1.5 block text-xs text-muted">{k.hint(policy)}</span>
                <Bar share={Math.min(1, own.length / total)} className="h-1.5" />
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
  return <div className="grid flex-1 content-between gap-x-8 gap-y-5 md:max-xl:grid-cols-2">{group('خصم', CUTS)}{group('زيادة', EXTRAS)}</div>;
}

function ShiftTime({ rows }: { rows: Row[] }) {
  const inShift = rows.filter((r) => isJudged(r.day));
  const part = (key: keyof Day['shiftSplit']) => sum(inShift, (d) => d.shiftSplit[key]);
  const all = part('totalMin');
  const work = part('workMin');
  if (!all) return <Empty>الشيفت لسه مبدأش.</Empty>;
  return (
    <Donut format={brief} slices={[
      { label: 'شغال', value: work, stroke: 'var(--color-mark)', dot: 'bg-mark' }, { label: 'ساكت وطلاب مستنيين', value: part('slackMin'), stroke: 'var(--color-mark-bad)', dot: 'bg-mark-bad' },
      { label: 'ساكت ومحدش مستني', value: part('quietMin'), stroke: 'var(--color-mark-2)', dot: 'bg-mark-2' }, { label: 'قبل أول رسالة وبعد آخر رسالة', value: all - work - part('slackMin') - part('quietMin'), stroke: 'var(--color-mark-3)', dot: 'bg-mark-3' },
    ]}>
      <span className="text-lg font-medium">{brief(work)}</span><span className="text-xs text-muted">شغل فعلي</span>
    </Donut>
  );
}

/* ————— يوم بيوم ————— */

/** صف لكل يوم أو لكل سيلز، وكلهم على نفس المحور. */
function Strips({ rows, title, onOpen }: { rows: Row[]; title: (r: Row) => ReactNode; onOpen: (r: Row) => void }) {
  const [limit, setLimit] = useState(PAGE);
  const range = stripRange(rows);
  const grid = 'sm:grid sm:grid-cols-[8.5rem_minmax(0,1fr)_9rem] sm:items-center sm:gap-x-5';
  return (
    <>
      <div className={grid}><span className="max-sm:hidden" /><StripScale range={range} /></div>
      <ul className="-mx-3">
        {rows.slice(0, limit).map((r, i) => {
          const state = dayState(r.day);
          return (
            <li key={`${r.rep.accountId}|${r.day.date}`}>
              <button type="button" onClick={() => onOpen(r)} className={`w-full rounded-md px-3 py-2.5 text-start transition-colors hover:bg-subtle max-sm:flex max-sm:flex-wrap max-sm:justify-between max-sm:gap-y-2 ${grid}`}>
                <span className="min-w-0">
                  <span className="block truncate font-medium">{title(r)}</span>
                  <span className="block text-xs text-muted">{r.day.first === null ? 'مفيش رسايل' : `${r.day.firstLabel} لـ ${r.day.lastLabel}`}</span>
                </span>
                <span className="max-sm:order-last max-sm:w-full"><DayStrip rep={r.rep} day={r.day} range={range} order={i} /></span>
                <span className="flex sm:justify-end"><Pill tone={state.tone}>{state.label}</Pill></span>
              </button>
            </li>
          );
        })}
      </ul>
      {rows.length > limit && <Button variant="ghost" className="mt-2 w-full text-muted" onClick={() => setLimit(rows.length)}>عرض {num(rows.length - limit)} كمان</Button>}
      <StripLegend />
    </>
  );
}

/** كل سيلز قدام كل يوم. المربع بيفتح تفاصيل اليوم. */
function TeamMap({ reps, days, dimmed, onOpen, onRep }: { reps: AttendanceRep[]; days: string[]; dimmed: (d: Day) => boolean; onOpen: (r: Row) => void; onRep: (id: string) => void }) {
  const seen = useSeen();
  const roomy = days.length <= 8;
  return (
    <>
      <div className="relative overflow-x-auto">
        <table className={`w-full table-fixed border-separate border-spacing-1 ${roomy ? 'min-w-184' : 'min-w-240 pointer-coarse:min-w-340'}`}>
          <thead>
            <tr className="text-xs text-muted"><th className="sticky start-0 z-10 w-28 bg-surface sm:w-36"><span className="sr-only">السيلز</span></th>
              {days.map((d) => <th key={d} scope="col" className="pb-1 font-normal tabular-nums">{roomy ? <>{dayName(d)}<span className="block">{dayShort(d)}</span></> : <><span className="sr-only">{dayLong(d)}</span><span aria-hidden="true">{Number(d.slice(8))}</span></>}</th>)}</tr>
          </thead>
          <tbody>
            {reps.map((rep, row) => (
              <tr key={rep.accountId}>
                <th scope="row" className="sticky start-0 z-10 bg-surface text-start font-medium"><button type="button" onClick={() => onRep(rep.accountId)} className="max-w-full truncate rounded-sm underline-offset-4 pointer-coarse:h-11 hover:underline">{rep.accountName}</button></th>
                {days.map((date, i) => {
                  const day = rep.days.find((d) => d.date === date);
                  if (!day) return <td key={date} className="text-center text-muted"><span aria-label="قبل ما المتابعة تبدأ">—</span></td>;
                  const state = dayState(day);
                  return (
                    <motion.td key={date} className="p-0" initial={{ opacity: 0, scale: 0.85 }} animate={seen ? { opacity: dimmed(day) ? 0.2 : 1, scale: 1 } : undefined} transition={{ duration: 0.35, ease: EASE, delay: row * 0.03 + i * 0.012 }}>
                      <button type="button" title={state.label} aria-label={`${rep.accountName}، ${dayLong(date)}: ${state.label}`} onClick={() => onOpen({ rep, day })} className={`block h-11 w-full truncate rounded-sm px-1 text-xs transition-opacity hover:opacity-80 ${state.fill}`}>{roomy && state.label}</button>
                    </motion.td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="mt-4 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted">
        {[['bg-mark', 'في ميعاده'], ['bg-mark-bad', 'تأخير أو تكاسل'], ['bg-danger-soft border border-mark-bad', 'غياب'], ['bg-warning-soft border border-field', 'واتسي مقفول'], ['bg-mark-2', 'مشي بدري'], ['bg-mark-3', 'اشتغل في الإجازة'], ['bg-track', 'إجازة']].map(([dot, label]) => <li key={label} className="flex items-center gap-2"><span className={`size-2 rounded-full ${dot}`} />{label}</li>)}
      </ul>
    </>
  );
}

function TeamTable({ reps, onRep }: { reps: AttendanceRep[]; onRep: (id: string) => void }) {
  const cell = (days: number, min: number, bad = false) => <td className="px-3 py-3 whitespace-nowrap">{days ? <><span className={`block ${bad ? 'font-medium text-danger' : 'font-medium'}`}>{brief(min)}</span><span className="block text-xs text-muted">في {daysCount(days)}</span></> : <span className="text-muted">—</span>}</td>;
  return (
    <div className="-mx-3 overflow-x-auto">
      <table className="w-full min-w-240 text-start tabular-nums">
        <thead><tr className="text-xs text-muted">{['السيلز', 'أيام الشغل', 'أول رسالة', 'آخر رسالة', 'شغل فعلي', 'تأخير', 'تكاسل', 'غياب', 'بونص', 'أوفر تايم'].map((h, i) => <th key={h} scope="col" className={`px-3 pb-2 text-start font-normal ${i ? '' : 'sticky start-0 z-10 bg-surface'}`}>{h}</th>)}</tr></thead>
        <tbody>
          {reps.map((r) => {
            const t = r.totals;
            return (
              <tr key={r.accountId} className="border-t border-line">
                <th scope="row" className="sticky start-0 z-10 bg-surface px-3 py-3 text-start font-normal"><button type="button" onClick={() => onRep(r.accountId)} className="rounded-sm text-start"><span className="block font-medium underline-offset-4 hover:underline">{r.accountName}</span><span className="block text-xs text-muted max-sm:w-28 sm:whitespace-nowrap">{hoursOf(r)}{!r.schedule.custom && ' (افتراضي)'}</span></button></th>
                <td className="px-3 py-3 whitespace-nowrap">{t.workDays ? `${num(t.daysWorked)} من ${num(t.workDays)}` : <span className="text-muted">—</span>}</td>
                <td className="px-3 py-3 whitespace-nowrap">{t.avgShiftFirst}</td>
                <td className="px-3 py-3 whitespace-nowrap">{t.avgShiftLast}</td>
                <td className="px-3 py-3 whitespace-nowrap">{t.shiftWorkMin ? brief(t.shiftWorkMin) : <span className="text-muted">—</span>}</td>
                {cell(t.lateDays, t.lateMin, true)}{cell(t.slackDays, t.slackMin, true)}
                <td className="px-3 py-3 whitespace-nowrap">{t.absentDays ? <span className="font-medium text-danger">{daysCount(t.absentDays)}</span> : <span className="text-muted">—</span>}{!!t.offlineDays && <span className="block text-xs text-muted">واتسي مقفول {daysCount(t.offlineDays)}</span>}</td>
                {cell(t.bonusDays, t.bonusMin)}{cell(t.overtimeDays, t.overtimeMin)}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** كل مرة اشتغل فيها بره مواعيده، واتحسبت ولا لأ. */
const bucket = (kind: string) => (kind === 'offday' ? 'after' : kind);
function OutsideList({ rows, extraMin, onOpen }: { rows: Row[]; extraMin: number; onOpen: (r: Row) => void }) {
  return (
    <ul className="-mx-3 max-h-120 overflow-y-auto" tabIndex={0} aria-label="الشغل بره المواعيد">
      {rows.map((r) => (
        <li key={r.day.date}>
          <button type="button" onClick={() => onOpen(r)} className="grid w-full gap-x-5 gap-y-1 rounded-md px-3 py-3 text-start transition-colors hover:bg-subtle sm:grid-cols-[8.5rem_minmax(0,1fr)]">
            <span><span className="block font-medium">{dayName(r.day.date)}</span><span className="block text-xs text-muted">{dayShort(r.day.date)}</span></span>
            <span className="space-y-1.5">
              {r.day.outsideSessions.map((x) => {
                const counted = r.day.outsideSessions.filter((o) => bucket(o.kind) === bucket(x.kind)).reduce((t, o) => t + o.minutes, 0) >= extraMin;
                return (
                  <span key={x.fromMin} className="flex flex-wrap justify-between gap-x-4">
                    <span>{span(x)}<span className="text-muted">، {minutes(x.minutes)}، {sent(x)}</span></span>
                    <span className={counted ? 'font-medium text-success' : 'text-muted'}>{counted ? (x.kind === 'before' ? 'بونص' : 'أوفر تايم') : `أقل من ${minutes(extraMin)}، مش محسوب`}</span>
                  </span>
                );
              })}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/* ————— تفاصيل اليوم ————— */

function HourBars({ day }: { day: Day }) {
  const most = Math.max(1, ...day.hours.map((h) => h.sales));
  return (
    <ul className="flex h-36 gap-1.5">
      {day.hours.map((h, i) => (
        <li key={h.hour} className="flex min-w-0 flex-1 flex-col items-center gap-1.5 text-xs">
          <span className="flex w-full flex-1 flex-col items-center justify-end gap-1">
            <span aria-hidden="true" className={h.sales ? 'tabular-nums' : 'text-danger'}>{h.sales || (h.cls === 'neglect' ? '✕' : '')}</span>
            <motion.span aria-hidden="true" className={`w-full max-w-9 rounded-sm ${h.sales ? 'bg-mark' : h.cls === 'neglect' ? 'bg-mark-bad' : 'bg-track'}`} initial={{ height: '0%' }} animate={{ height: h.sales ? `${Math.max(8, (h.sales / most) * 80)}%` : '6%' }} transition={{ duration: 0.7, ease: EASE, delay: 0.15 + i * 0.03 }} />
          </span>
          <span aria-hidden="true" className="text-muted">{h.hour % 12 || 12}</span>
          <span className="sr-only">الساعة {h.label}: {h.sales ? sent({ msgs: h.sales, students: 0 }) : h.cls === 'neglect' ? `مفيش رد وطالب مستني ${minutes(h.waitingMin)}` : h.cls === 'future' ? 'لسه مجتش' : 'مفيش رسايل'}</span>
        </li>
      ))}
    </ul>
  );
}

const STORY = { work: 'شغال', slack: 'تكاسل: ساكت وطلاب مستنيين', quiet: 'ساكت ومحدش مستني', before: 'قبل أول رسالة', after: 'بعد آخر رسالة', none: 'مبعتش ولا رسالة' };
function DayDetail({ rep, day, policy }: { rep: AttendanceRep; day: Day; policy: Policy }) {
  const state = dayState(day);
  const story = [
    ...day.shiftTimeline.map((x) => ({ ...x, title: STORY[x.type], dot: x.type === 'work' ? 'bg-mark' : x.type === 'slack' ? 'bg-mark-bad' : 'bg-mark-3' })),
    ...day.outsideSessions.map((x) => ({ ...x, title: 'شغال بره مواعيده', dot: 'bg-mark-2' })),
  ].sort((a, b) => a.fromMin - b.fromMin);
  const facts = KINDS.filter((k) => has(day, k.key) && k.minutes).map((k) => [k.title, brief(k.minutes!(day)), CUTS.includes(k)] as const);
  return (
    <div className="space-y-8 px-6 pt-2 pb-4">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><p className="text-lg font-medium">{rep.accountName}</p><p className="text-muted">{day.isWorkDay ? `ميعاده ${hoursOf(rep)}` : 'يوم إجازته'}</p></div>
          <Pill tone={state.tone}>{state.label}</Pill>
        </div>
        {day.absent && <p className="mt-4 rounded-md bg-danger-soft px-3.5 py-2.5 text-danger">{day.customerMsgs ? 'طلاب بعتوله ومردش على حد طول اليوم.' : 'مفيش أي رسايل. غايب، أو برنامج واتسي كان مقفول عنده.'}</p>}
        {day.offline && <p className="mt-4 rounded-md bg-warning-soft px-3.5 py-2.5 text-warning">مفيش رسايل، وبرنامج واتسي مكانش شغال أو مش متأكدين إنه كان شغال. اليوم مش محسوب غياب، راجع معاه.</p>}
        <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3">
          {([['أول رسالة', day.firstLabel], ['آخر رسالة', day.lastLabel], ...facts, ['شغل فعلي في الشيفت', day.shiftWorkMin ? brief(day.shiftWorkMin) : '—'], ['شاتات', num(day.chats)], ['بيرد في', day.medianReplyMin === null ? '—' : day.medianReplyMin < 1 ? 'أقل من دقيقة' : brief(day.medianReplyMin)]] as [string, string, boolean?][]).map(([label, value, bad]) => (
            <div key={label}><dt className="text-xs text-muted">{label}</dt><dd className={`text-base font-medium ${bad ? 'text-danger' : ''}`}>{value}</dd></div>
          ))}
        </dl>
      </div>
      {day.isWorkDay && day.shiftSplit.totalMin > 0 && (
        <section>
          <h3 className="text-base font-medium">رسايله كل ساعة في الشيفت</h3>
          {day.hours.some((h) => h.cls === 'neglect') && <p className="text-xs text-muted">الأحمر: ساعة من غير ولا رد وطالب مستني.</p>}
          <div className="mt-3"><HourBars day={day} /></div>
        </section>
      )}
      {story.length > 0 && (
        <section>
          <h3 className="text-base font-medium">اليوم بالترتيب</h3>
          <p className="text-xs text-muted">الرسايل اللي بينها {minutes(policy.sessionGapMin)} أو أقل بتتحسب شغل متصل.</p>
          <ol className="mt-4">
            {story.map((x, i) => (
              <li key={`${x.fromMin}-${x.title}`} className="relative flex gap-4 pb-5 last:pb-0">
                {i < story.length - 1 && <span aria-hidden="true" className="absolute start-1 top-4 -bottom-1 w-px bg-line" />}
                <span aria-hidden="true" className={`mt-1.5 size-2.25 shrink-0 rounded-full ${x.dot}`} />
                <span className="min-w-0 flex-1"><span className="flex justify-between gap-3"><span className={x.title.startsWith('تكاسل') ? 'font-medium text-danger' : x.msgs ? 'font-medium' : ''}>{x.title}</span><span className="shrink-0 tabular-nums">{brief(x.minutes)}</span></span>
                  <span className="block text-xs text-muted">{span(x)}{x.msgs > 0 && `، ${sent(x)}`}</span></span>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

/* ————— الشاشة ————— */

export function Attendance() {
  const { period, rep: repId, show, day: openDay, chatRep, update } = useFilters();
  const { version, offline } = useLive();
  // بيانات الفريق كله دايمًا، فالتنقل بين السيلز فوري.
  const now = useApi<Data>(`/manager-report?period=${period.key}`, version);
  const accounts = useApi<{ accounts: { id: string; name: string }[] }>('/accounts');
  const { data, error } = useHeld({ data: now.data, error: now.error }, !now.loading);

  const tracked = (data?.reps ?? []).filter((r) => r.days.length);
  const rep = repId ? tracked.find((r) => r.accountId === repId) : undefined;
  const reps = rep ? [rep] : repId ? [] : tracked;
  const rows: Row[] = reps.flatMap((r) => r.days.map((day) => ({ rep: r, day })));
  const kind = KINDS.find((k) => k.key === show);
  const match = (d: Day) => !kind || has(d, kind.key);
  const days = [...new Set(rows.map((r) => r.day.date))].sort();
  const listed = rows.filter((r) => match(r.day)).sort((a, b) => (a.day.date < b.day.date ? 1 : a.day.date > b.day.date ? -1 : 0));
  const outside = rows.filter((r) => r.day.outsideSessions.length).reverse();
  const opened = openDay ? tracked.find((r) => r.accountId === (chatRep ?? repId)) : undefined;
  const detail = opened?.days.find((d) => d.date === openDay);

  const openRep = (id: string | null) => { update({ rep: id }); window.scrollTo(0, 0); };
  const open = (r: Row) => update({ day: r.day.date, chatRep: r.rep.accountId });
  const clear = kind && <MoreButton onClick={() => update({ show: null })}>عرض كل الأيام</MoreButton>;
  const single = reps.length === 1;
  const nothing = <Empty>مفيش {kind?.title} هنا.</Empty>;

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          {repId && <IconButton label="رجوع لكل السيلز" className="-ms-2" onClick={() => openRep(null)}><ArrowRight size={20} /></IconButton>}
          <div>
            <h1 className="text-xl font-medium">{rep ? `حضور ${rep.accountName}` : 'الحضور'}</h1>
            <p className="text-muted">{rangeLabel(periodRange(period.key))}</p>
          </div>
        </div>
        <Filters report period={period.key} rep={repId} reps={accounts.data?.accounts ?? []} onChange={(c) => update({ ...c, day: null, chatRep: null })} />
      </header>
      {(offline || (error && data)) && <OfflineNotice />}

      <div inert={now.loading} className={`mt-6 transition-opacity duration-200 ${now.loading && data ? 'opacity-60 delay-200' : ''}`}>
        {!data ? (
          error ? <Box title="الحضور"><LoadError message={error} onRetry={now.retry} /></Box>
            : <div role="status" className="grid gap-4 xl:grid-cols-3"><span className="sr-only">جاري تحميل الحضور</span>{[0, 1, 2].map((i) => <Skeleton key={i} className="h-96 rounded-lg" />)}</div>
        ) : !rows.length ? (
          <Box title={repId ? 'مفيش حضور للسيلز ده' : 'مفيش حضور في الفترة دي'}><p className="text-muted">الحضور بيتحسب من أول رسالة للسيلز بعد ما يتوصل بواتسي. اختار فترة تانية{repId && ' أو سيلز تاني'}.</p></Box>
        ) : (
          <div className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2 xl:grid-cols-3">
            <Reveal><CleanCard rows={rows} /></Reveal>
            <Box title="الحساب" note={kind ? undefined : 'اختار بند عشان تشوف أيامه'} order={1} className="md:max-xl:order-1 md:max-xl:col-span-2"><Ledger rows={rows} policy={data.policy} active={kind?.key ?? null} onPick={(key) => update({ show: key === show ? null : key })} /></Box>
            <Box title="وقت الشيفت راح فين" order={2}><ShiftTime rows={rows} /></Box>

            <div className="space-y-4 md:col-span-2 md:max-xl:order-2 xl:col-span-3">
              {single ? (
                <Box title={kind ? `أيام ${kind.title}` : 'يوم بيوم'} note={`ميعاده ${hoursOf(reps[0])}، ${offOf(reps[0])}${reps[0].schedule.custom ? '' : '. مواعيد افتراضية، محدش حددله مواعيد لسه'}`} action={clear}>
                  {listed.length ? <Strips key={`${period.key}|${show}`} rows={listed} title={(r) => `${dayName(r.day.date)} ${dayShort(r.day.date)}`} onOpen={open} /> : nothing}
                </Box>
              ) : days.length <= 2 ? [...days].reverse().map((date) => {
                const own = listed.filter((r) => r.day.date === date);
                return <Box key={date} title={dayLong(date)} note={kind && `أيام ${kind.title}`} action={clear}>{own.length ? <Strips rows={own} title={(r) => r.rep.accountName} onOpen={open} /> : nothing}</Box>;
              }) : (
                <Box title="يوم بيوم" note={kind ? `أيام ${kind.title} بس` : 'كل يوم بيفتح تفاصيله'} action={clear}><TeamMap reps={reps} days={days} dimmed={(d) => !match(d)} onOpen={open} onRep={openRep} /></Box>
              )}
              {single ? (
                <Box title="الشغل بره مواعيده" note={outside.length ? `${brief(sum(outside, (d) => d.outsideSessions.reduce((t, x) => t + x.minutes, 0)))} في ${count(outside.length, 'يوم', 'يومين', 'أيام')}` : undefined}>
                  {outside.length ? <OutsideList rows={outside} extraMin={data.policy.extraMin} onOpen={open} /> : <Empty>مشتغلش بره مواعيده في الفترة دي.</Empty>}
                </Box>
              ) : <Box title="كل سيلز" note="أول وآخر رسالة في المتوسط، جوه الشيفت"><TeamTable reps={reps} onRep={openRep} /></Box>}
            </div>
          </div>
        )}
      </div>

      <AnimatePresence>
        {detail && opened && data && <Drawer key="day" title={dayLong(detail.date)} onClose={() => update({ day: null, chatRep: null })}><DayDetail rep={opened} day={detail} policy={data.policy} /></Drawer>}
      </AnimatePresence>
    </>
  );
}

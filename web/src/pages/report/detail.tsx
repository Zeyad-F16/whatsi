import type { ReactNode } from 'react';
import { brief, dayState, has, sent, span, type AttendanceRep, type Day } from '../../lib/attendance';
import { cairoDay, chatsCount, clock, count, dayLong, dayName, dayShort, duration, latin, length, num, stampFixed } from '../../lib/format';
import { AXES, CONDUCT, DEALS, PACKAGES, STAGES, UNANSWERED, VIOLATIONS, humanize } from '../../lib/labels';
import { hasUnanswered, isCritical, isScorable, noNextStep, type Chat, type Pending, type RepResponse } from '../../lib/qc';
import type { Block } from './Paper';
import { Score, facts, heading, parts, table } from './parts';

/** الحقول الزيادة اللي /manager-report بيرجعها للتقرير. */
export type FullDay = Day & { shiftMsgs: number; shiftChats: number; longestWaitMin: number | null; earlyLeaveMin: number };
export type FullRep = Omit<AttendanceRep, 'days'> & {
  days: FullDay[];
  totals: AttendanceRep['totals'] & { activeHours: number; shiftHours: number; neglectHours: number; outsideChats: number; outsideWorkMin: number; outsideMsgs: number; under5: number | null; unreplied: number; avgShiftFirst: string; avgShiftLast: string };
  stats: { chats: number; totalMessages: number; salesMessages: number; customerMessages: number; leads: number; followups: number };
  questions: { customer: string; question: string; status: string; salesReply?: string; inPlaybook: boolean }[];
  textAbuse: { time: string; timestamp?: string; sender: string; customerName: string; text: string }[];
  voiceAbuse: { time: string; timestamp?: string; sender: string; customerName: string; transcript: string }[];
  voices: { time: string; timestamp?: string; sender: string; customerName: string; customerPhone: string; durationSec: number | null; transcript: string; tone: string; abuseReason: string; abusive: boolean }[];
  monthly: { date: string; score: number; leads: number; followups: number; conversations: number; improvement: string }[];
};

/** تاريخ ثابت: «امبارح» على ورق مالهاش معنى بعد يومين. */
export function fixed(text: string | null | undefined) {
  const plain = latin(text);
  const [, d, m, y, time] = plain.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})[،,]?\s*(.*)$/) ?? [];
  return y ? `${dayShort(`${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`)} ${clock(time)}` : clock(plain);
}
const at = (x: { time: string; timestamp?: string }) => (x.timestamp ? stampFixed(x.timestamp) : fixed(x.time));
const who = (sender: string) => (sender === 'sales' ? 'السيلز' : 'الطالب');
const small = (node: ReactNode) => <span className="text-xs">{node}</span>;
const muted = (node: ReactNode) => <span className="text-xs text-report-muted">{node}</span>;
const times = (n: number) => count(n, 'مرة', 'مرتين', 'مرات').replace('مرة واحد', 'مرة واحدة');
const messages = (n: number) => count(n, 'رسالة', 'رسالتين', 'رسايل').replace('رسالة واحد', 'رسالة واحدة');
const empty = (text: string): Block => ({ node: <p className="text-report-muted">{text}</p> });
const minutes = (n: number | null) => (n === null ? '—' : n < 1 ? 'أقل من دقيقة' : brief(n));
const dayCell = (day: string) => <><span className="block font-medium">{dayName(day)}</span>{muted(dayShort(day))}</>;

/* ————— الفريق ————— */

export function teamDetail(reps: FullRep[], policy: { graceMin: number; idleGapMin: number; extraMin: number; sessionGapMin: number }): Block[] {
  const cut = (days: number, min: number) => (days ? <><span className="block font-medium text-danger">{brief(min)}</span>{muted(count(days, 'يوم', 'يومين', 'أيام'))}</> : '—');
  const plus = (days: number, min: number) => (days ? <><span className="block font-medium">{brief(min)}</span>{muted(count(days, 'يوم', 'يومين', 'أيام'))}</> : '—');
  return [
    heading('الحضور والحساب', 'لكل سيلز على مواعيده هو'),
    ...table('team-pay', 'minmax(0,1.5fr) repeat(7,minmax(0,1fr))', ['السيلز', 'أيام الشغل', 'بونص', 'أوفر تايم', 'تأخير', 'تكاسل', 'غياب', 'مشي بدري'], reps.map(({ accountName, totals: t }) => [
      <span className="font-medium">{accountName}</span>, `${t.daysWorked} من ${t.workDays}`, plus(t.bonusDays, t.bonusMin), plus(t.overtimeDays, t.overtimeMin), cut(t.lateDays, t.lateMin), cut(t.slackDays, t.slackMin),
      t.absentDays ? <span className="font-medium text-danger">{count(t.absentDays, 'يوم', 'يومين', 'أيام')}</span> : '—', plus(t.earlyLeaveDays, t.earlyLeaveMin),
    ])),
    heading('الشغل والرد', 'ساعات النشاط هي اللي فيها ولو رسالة واحدة جوه الشيفت'),
    ...table('team-work', 'minmax(0,1.5fr) repeat(8,minmax(0,1fr))', ['السيلز', 'أول رسالة', 'آخر رسالة', 'ساعات نشاط', 'ساعات من غير رد', 'رسايله', 'طلاب جداد', 'متابعات', 'رد في 5 دقايق'], reps.map(({ accountName, totals: t, stats: s }) => [
      <span className="font-medium">{accountName}</span>, small(clock(t.avgShiftFirst)), small(clock(t.avgShiftLast)), small(`${t.activeHours} من ${t.shiftHours}`),
      <span className={t.neglectHours ? 'font-medium text-danger' : ''}>{num(t.neglectHours)}</span>, num(s.salesMessages), num(s.leads), num(s.followups), t.under5 === null ? '—' : `${t.under5}%`,
    ])),
    heading('إزاي الأرقام دي اتحسبت'),
    { node: (
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-xs [&>dt]:font-medium">
        <dt>شغل فعلي</dt><dd>الرسايل اللي بينها {policy.sessionGapMin} دقيقة أو أقل بتتحسب شغل متصل، من أول رسالة لآخر رسالة.</dd>
        <dt>تأخير</dt><dd>أول رسالة بعد ميعاده بأكتر من {policy.graceMin} دقيقة.</dd>
        <dt>تكاسل</dt><dd>{policy.idleGapMin} دقيقة أو أكتر جوه الشيفت من غير ولا رسالة، وفيه طالب مستني رد.</dd>
        <dt>بونص</dt><dd>شغل فعلي قبل ميعاده. أقل من {policy.extraMin} دقايق في اليوم مبيتحسبش.</dd>
        <dt>أوفر تايم</dt><dd>شغل فعلي بعد ميعاده أو في يوم إجازته، بنفس الحد.</dd>
        <dt>غياب</dt><dd>يوم شغل مفيهوش ولا رسالة منه: يا إما غاب، يا إما البرنامج كان مقفول.</dd>
        <dt>سرعة الرد</dt><dd>جوه مواعيد الشغل بس. الليل والإجازة مبيتحسبوش تأخير.</dd>
      </dl>
    ) },
  ];
}

/* ————— السيلز ————— */

const FILL: Record<string, string> = { work: 'bg-report-blue', slack: 'bg-mark-bad' };

/** اليوم على خط واحد، وتحته الفترات بالدقيقة. */
function DayLine({ rep, day }: { rep: FullRep; day: FullDay }) {
  const from = Math.min(rep.schedule.startMin, ...day.outsideSessions.map((x) => x.fromMin));
  const to = Math.max(rep.schedule.endMin, ...day.outsideSessions.map((x) => x.toMin));
  const place = (a: number, b: number) => ({ insetInlineStart: `${((a - from) / (to - from)) * 100}%`, width: `${((b - a) / (to - from)) * 100}%` });
  const s = day.shiftSplit;
  const spans = day.shiftTimeline.filter((x) => x.type === 'work' || x.type === 'slack');
  return (
    <div className="border-b border-report-line py-3">
      <p className="flex items-baseline gap-3"><span className="font-medium">{dayLong(day.date)}</span>
        {muted([['شغل فعلي', s.workMin], ['تكاسل', s.slackMin], ['ساكت ومحدش مستني', s.quietMin], ['قبل أول رسالة', s.beforeMin], ['بعد آخر رسالة', s.afterMin]].filter(([, n]) => n).map(([label, n]) => `${label} ${brief(n as number)}`).join('، '))}</p>
      <div className="relative mt-2 h-4">
        <span className="absolute inset-x-0 top-1/2 h-px bg-report-line" />
        {day.isWorkDay && <span className="absolute inset-y-0 rounded-sm bg-report-line" style={place(rep.schedule.startMin, rep.schedule.endMin)} />}
        {spans.map((x) => <span key={x.fromMin} className={`absolute inset-y-0 min-w-0.5 ${FILL[x.type]}`} style={place(x.fromMin, x.toMin)} />)}
        {day.outsideSessions.map((x) => <span key={x.fromMin} className="absolute inset-y-0 min-w-0.5 bg-report-sky" style={place(x.fromMin, x.toMin)} />)}
      </div>
      {spans.length > 0 && (
        <ul className="mt-2 grid grid-cols-2 gap-x-6 gap-y-0.5 text-xs">
          {spans.map((x) => <li key={x.fromMin} className="flex items-center gap-2"><span className={`size-1.5 shrink-0 rounded-full ${FILL[x.type]}`} /><span>{span(x)}: {x.type === 'work' ? `شغال ${brief(x.minutes)}، ${sent(x)}` : <span className="text-danger">تكاسل {brief(x.minutes)}</span>}</span></li>)}
        </ul>
      )}
    </div>
  );
}

function dayNotes(d: FullDay) {
  const notes = ([['late', 'تأخير', d.lateMin, 'text-danger'], ['slack', 'تكاسل', d.slackMin, 'text-danger'], ['early_leave', 'مشي بدري', d.earlyLeaveMin, 'text-warning'], ['bonus', 'بونص', d.earlyStartMin, 'text-success'], ['overtime', 'أوفر تايم', d.overtimeMin, 'text-success']] as const).filter(([kind]) => has(d, kind));
  if (notes.length) return <span className="flex flex-wrap gap-x-3 text-xs">{notes.map(([kind, label, min, tone]) => <span key={kind} className={tone}>{label} {brief(min)}</span>)}</span>;
  const state = dayState(d);
  return <span className={`text-xs ${state.tone === 'danger' ? 'text-danger' : state.tone === 'good' ? 'text-success' : 'text-report-muted'}`}>{state.label}</span>;
}

function attendance(rep: FullRep): Block[] {
  const id = rep.accountId;
  const t = rep.totals;
  const days = rep.days;
  const active = days.filter((d) => d.shiftTimeline.some((x) => x.type === 'work' || x.type === 'slack'));
  const hours = days.filter((d) => d.isWorkDay && d.hours.length);
  const outside = days.flatMap((day) => day.outsideSessions.map((x) => {
    // البونص لوحده والبعد لوحده والليل لوحده، زي ما السيرفر بيحسبهم.
    const total = day.outsideSessions.filter((o) => o.kind === x.kind).reduce((sum, o) => sum + o.minutes, 0);
    return { day, x, counted: total >= 5 };
  }));
  return [
    heading('الحضور يوم بيوم', `في المتوسط أول رسالة ${clock(t.avgShiftFirst)} وآخر رسالة ${clock(t.avgShiftLast)}`),
    ...table(`days-${id}`, '84px 96px minmax(0,1fr) 84px 110px 62px', ['اليوم', 'أول وآخر رسالة', 'الحالة', 'بعت', 'سرعة الرد', 'من غير رد'], days.map((d) => [
      dayCell(d.date), d.shiftMsgs ? small(<>{clock(d.shiftFirstLabel)}<span className="block">{clock(d.shiftLastLabel)}</span></>) : '—', dayNotes(d), d.shiftMsgs ? <>{small(messages(d.shiftMsgs))}<span className="block text-xs text-report-muted">في {chatsCount(d.shiftChats)}</span></> : '—', d.medianReplyMin === null ? '—' : <>{small(minutes(d.medianReplyMin))}{!!d.longestWaitMin && <span className="block text-xs text-report-muted">أطولهم {minutes(d.longestWaitMin)}</span>}</>, <span className={d.unreplied ? 'font-medium text-warning' : ''}>{d.unreplied || '—'}</span>,
    ]), [0, 2]),
    ...(hours.length ? [heading('رسايله ساعة بساعة', 'جوه الشيفت. الأحمر ساعة فيها طالب مستني ومبعتش ولا رسالة'),
      ...table(`hours-${id}`, `78px repeat(${hours[0].hours.length},minmax(0,1fr))`, ['اليوم', ...hours[0].hours.map((h) => `${h.hour % 12 || 12} ${h.hour % 24 < 12 ? 'ص' : 'م'}`)], hours.map((d) => [
        small(dayName(d.date)), ...d.hours.map((h) => <span className={`block rounded-sm py-0.5 text-xs tabular-nums ${h.cls === 'active' ? 'bg-report-tint font-medium text-report-blue' : h.cls === 'neglect' ? 'bg-danger-soft text-danger' : 'text-report-muted'}`}>{h.cls === 'active' ? h.sales : h.cls === 'neglect' ? '0' : '—'}</span>),
      ]), [0], true)] : []),
    ...(active.length ? [heading('الشيفت بالدقيقة', 'الأزرق شغال، والأحمر ساكت وطلاب مستنيين، والسماوي بره مواعيده'), ...active.map((day): Block => ({ node: <DayLine rep={rep} day={day} /> }))] : []),
    heading('الشغل بره مواعيده', outside.length ? `${brief(t.outsideWorkMin)}، ${messages(t.outsideMsgs)} في ${chatsCount(t.outsideChats)}` : undefined),
    ...(outside.length ? table(`outside-${id}`, '110px minmax(0,1fr) minmax(0,1.7fr) 74px minmax(0,1.4fr) minmax(0,1.1fr)', ['اليوم', 'إمتى', 'الوقت', 'المدة', 'بعت', 'الحساب'], outside.map(({ day, x, counted }) => [
      small(`${dayName(day.date)} ${dayShort(day.date)}`), small(x.kindLabel), small(span(x)), brief(x.minutes), small(sent(x)), counted ? <span className="text-xs font-medium">{x.kind === 'before' ? 'بونص' : 'أوفر تايم'}</span> : muted('أقل من 5 دقايق'),
    ]), [0, 1, 2], true) : [empty('مشتغلش بره مواعيده في الفترة دي.')]),
  ];
}

const SPEEDS = ['أقل من 5 دقايق', 'من 5 لـ 30 دقيقة', 'من نص ساعة لساعة', 'أكتر من ساعة'];
const SPEED_FILL = ['bg-report-blue', 'bg-report-sky', 'bg-report-muted', 'bg-mark-bad'];

function speed(id: string, response: RepResponse | undefined): Block[] {
  const buckets = SPEEDS.map((_, i) => (response?.firstReply.buckets[i] ?? 0) + (response?.repeatedReplies.buckets[i] ?? 0));
  const total = buckets.reduce((a, b) => a + b, 0);
  const pending = response?.pending ?? [];
  const more = (response?.pendingSalesReplyCount ?? 0) - pending.length;
  return [
    heading('سرعة الرد', total ? `${count(total, 'رد', 'ردين', 'ردود')}، المعتاد لأول رد ${duration(response?.firstReply.medianSeconds ?? response?.repeatedReplies.medianSeconds)}` : undefined),
    total ? { node: (
      <div>
        <div className="flex h-4 gap-0.5 overflow-hidden rounded-full">{buckets.map((n, i) => n > 0 && <span key={i} className={SPEED_FILL[i]} style={{ flexGrow: n, flexBasis: 0 }} />)}</div>
        <ul className="mt-3 grid grid-cols-4 gap-4">{buckets.map((n, i) => <li key={i}><span className="flex items-center gap-2 text-xs text-report-muted"><span className={`size-2 rounded-full ${SPEED_FILL[i]}`} />{SPEEDS[i]}</span><span className="font-semibold tabular-nums">{num(n)}</span> {muted(`${Math.round((n / total) * 100)}%`)}</li>)}</ul>
      </div>
    ) } : empty('مفيش ردود في الفترة دي.'),
    heading('طلاب مستنيين رد', pending.length ? `${num(response!.pendingSalesReplyCount)}، الأقدم الأول${more > 0 ? `. دول أقدم ${num(pending.length)}` : ''}` : undefined),
    ...(pending.length ? table(`pending-${id}`, 'minmax(0,1fr) minmax(0,1.2fr) minmax(0,1.1fr) minmax(0,2.4fr)', ['مستني من', 'الطالب', 'الحالة', 'آخر رسالة'], pending.map((p: Pending) => [
      <span className={`font-medium ${p.seconds > 3600 ? 'text-warning' : ''}`}>{duration(p.seconds)}</span>, <Student name={p.customerName} phone={p.customerPhone} />, small(p.unseen ? 'متفتحتش' : 'اتقرت ومتردش عليها'), <span className="line-clamp-3 text-xs">«{p.lastMessage.replace('🎤 ', '') || 'رسالة من غير نص'}»</span>,
    ]), [0, 1, 2, 3]) : [empty('مفيش طالب مستني رد.')]),
  ];
}

const Student = ({ name, phone }: { name: string; phone: string }) => <><bdi className="block truncate font-medium">{name || phone || 'رقم غير معروف'}</bdi>{name && phone && name !== phone && <span className="block text-xs text-report-muted"><bdi dir="ltr">{phone}</bdi></span>}</>;

function conduct(rep: FullRep, own: Chat[]): Block[] {
  const rows = [
    ...rep.textAbuse.map((a) => ({ title: `إساءة من ${who(a.sender)}`, danger: true, student: a.customerName, text: a.text, time: at(a) })),
    ...rep.voiceAbuse.map((a) => ({ title: `إساءة من ${who(a.sender)} في فويس`, danger: true, student: a.customerName, text: a.transcript, time: at(a) })),
    ...own.flatMap((c) => (c.qc.conduct?.flags ?? []).filter((f) => ![...rep.textAbuse.map((a) => a.text), ...rep.voiceAbuse.map((a) => a.transcript)].includes(f.quote)).map((f) => ({ title: CONDUCT[f.type] ?? 'تصرف محتاج مراجعة', danger: f.severity === 'high', student: c.customer || c.customerPhone, text: f.quote, time: fixed(f.time) }))),
  ];
  return [
    heading('سلوك محتاج انتباه', rows.length ? undefined : 'مفيش حاجة في الفترة دي'),
    ...(rows.length ? table(`conduct-${rep.accountId}`, 'minmax(0,1.2fr) minmax(0,1fr) minmax(0,2.4fr) minmax(0,1fr)', ['المشكلة', 'الطالب', 'الكلام', 'الوقت'], rows.flatMap((r) => parts(r.text).map((text, i) => [
      i ? muted('تكملة') : <span className={`font-medium ${r.danger ? 'text-danger' : 'text-warning'}`}>{r.title}</span>, i ? '' : <bdi className="block truncate">{r.student}</bdi>, small(`«${text}»`), i ? '' : muted(r.time),
    ])), [0, 1, 2, 3]) : []),
  ];
}

const SEVERE = 'rounded-sm bg-report-tint px-3 py-2';

/** الشات في كذا قطعة، عشان الطويل يكمّل في الصفحة اللي بعدها. */
function chatBlocks(chat: Chat): Block[] {
  const { qc } = chat;
  const deal = DEALS.find((d) => d.key === qc.deal?.status);
  const pack = PACKAGES[qc.packageDiscussed ?? ''];
  const open = (qc.unansweredQuestions ?? []).filter((q) => q.status !== 'answered');
  const line = (label: string, value: ReactNode) => <p className="text-xs"><span className="text-report-muted">{label}: </span>{value}</p>;
  return [
    { gap: 22, keep: true, node: (
      <div className="flex items-center gap-4 rounded-t-md bg-report-tint px-4 py-2.5">
        <div className="min-w-0 flex-1"><Student name={chat.customer} phone={chat.customerPhone} /></div>
        <p className="text-xs text-report-muted">{STAGES[qc.journeyStage ?? 0] ?? STAGES[0]}{deal && `، ${deal.title}`}{deal && qc.deal?.probability ? ` ${qc.deal.probability}%` : ''}، آخر رسالة {dayShort(cairoDay(chat.lastAt))}</p>
        <p className="w-20 text-end">{isScorable(chat) ? <span className="text-lg"><Score value={chat.score} /></span> : muted('كلام قليل')}</p>
      </div>
    ) },
    ...parts(humanize(qc.summary || qc.brief) || 'مفيش ملخص للشات ده.', 1400).map((text): Block => ({ node: <p className="px-4 pt-2.5">{text}</p> })),
    { gap: 8, node: (
      <div className="space-y-1 px-4">
        {line('الخطوة الجاية', qc.nextStep?.defined ? `${humanize(qc.nextStep.description)}${qc.nextStep.due ? ` (${latin(qc.nextStep.due)})` : ''}` : <span className="font-medium text-danger">مفيش خطوة متفق عليها</span>)}
        {pack && line('الباقة', `${pack.name}، ${num(pack.price)} جنيه`)}
        {(qc.priceQuoted || qc.priceCorrect === false) && line('السعر اللي اتقال', <>{latin(qc.priceQuoted) || 'مش واضح'}{qc.priceCorrect === false && <span className="font-medium text-danger">، غلط</span>}</>)}
        {deal && qc.deal?.reason && line('الصفقة', humanize(qc.deal.reason))}
        {qc.deal?.blocker && line('المانع', humanize(qc.deal.blocker))}
        {!!qc.strengths?.filter(Boolean).length && line('عمل كويس', qc.strengths.filter(Boolean).map(humanize).join('، '))}
      </div>
    ) },
    ...(qc.violations ?? []).map((v): Block => ({ gap: 10, node: (
      <div className="px-4">
        <p className="flex justify-between gap-3"><span className="font-medium">{VIOLATIONS[v.code] ?? 'مخالفة'}</span>{muted(fixed(v.time))}</p>
        {v.explanation && <p className="text-xs text-report-muted">{humanize(v.explanation)}</p>}
        {(v.quote || v.betterReply) && (
          <div className={`mt-1.5 grid gap-3 text-xs ${v.quote && v.betterReply ? 'grid-cols-2' : ''}`}>
            {v.quote && <p className={SEVERE}><span className="block text-report-muted">{v.quoteFrom === 'customer' ? 'الطالب سأل' : 'السيلز قال'}</span>«{v.quote}»</p>}
            {v.betterReply && <p className="rounded-sm bg-success-soft px-3 py-2 text-success"><span className="block">الأصح</span>«{v.betterReply}»</p>}
          </div>
        )}
      </div>
    ) })),
    ...(open.length ? [{ gap: 10, node: <div className="px-4"><p className="font-medium">أسئلة من غير إجابة</p><ul className="text-xs">{open.map((q, i) => <li key={i}>«{q.question}» <span className="text-report-muted">({UNANSWERED[q.status] ?? 'محتاج مراجعة'}{q.inPlaybook === false ? '، والإجابة مش في الـ Playbook' : ''})</span></li>)}</ul></div> }] : []),
  ];
}

/** كل حاجة عن السيلز بعد صفحتين الملخص. */
export function repDetail(rep: FullRep | undefined, id: string, own: Chat[], response: RepResponse | undefined): Block[] {
  const codes = new Map<string, number>();
  for (const c of own) for (const v of c.qc.violations ?? []) codes.set(v.code, (codes.get(v.code) ?? 0) + 1);
  const violations = [...codes].sort((a, b) => b[1] - a[1]);
  const order = DEALS.map((d) => d.key);
  const deals = own.filter((c) => order.includes(c.qc.deal?.status ?? '')).sort((a, b) => order.indexOf(a.qc.deal!.status) - order.indexOf(b.qc.deal!.status) || (b.qc.deal!.probability ?? 0) - (a.qc.deal!.probability ?? 0));
  const packs = Object.entries(PACKAGES).map(([key, p]) => [p.name, own.filter((c) => c.qc.packageDiscussed === key).length] as const).filter(([, n]) => n);
  const chats = [...own].sort((a, b) => (isScorable(a) ? a.score! : 101) - (isScorable(b) ? b.score! : 101));
  const axes = AXES.length;
  return [
    ...(rep ? [
      { ...heading('أرقام الفترة'), newPage: true },
      facts([['شاتات', num(rep.stats.chats)], ['كل الرسايل', num(rep.stats.totalMessages)], ['رسايله', num(rep.stats.salesMessages)], ['رسايل الطلاب', num(rep.stats.customerMessages)], ['طلاب جداد', num(rep.stats.leads)], ['متابعات', num(rep.stats.followups)]]),
      ...attendance(rep),
    ] : []),
    ...speed(id, response),
    heading('جودة البيع', own.length ? `من ${chatsCount(own.length)}، والتقييم على ${axes} مهارات` : undefined),
    ...(own.length ? [
      facts([['فيها غلطة خطيرة', num(own.filter(isCritical).length)], ['سعر أو باقة غلط', num(own.filter((c) => c.qc.priceCorrect === false).length)], ['سؤال من غير إجابة', num(own.filter(hasUnanswered).length)], ['من غير خطوة جاية', num(own.filter(noNextStep).length)], ['عرض باقة', num(packs.reduce((n, p) => n + p[1], 0))]]),
      ...(packs.length ? [{ gap: 10, node: <p className="text-xs text-report-muted">الباقات اللي عرضها: {packs.map(([name, n]) => `${name} في ${chatsCount(n)}`).join('، ')}.</p> }] : []),
    ] : [empty('مفيش شاتات متقيّمة في الفترة دي.')]),
    ...(violations.length ? [heading('كل المخالفات'), ...table(`codes-${id}`, 'minmax(0,1fr) 110px', ['المخالفة', 'اتكررت'], violations.map(([code, n]) => [VIOLATIONS[code] ?? 'مخالفة', times(n)]), [0], true)] : []),
    ...(rep ? conduct(rep, own) : []),
    heading('كل الصفقات', deals.length ? count(deals.length, 'صفقة', 'صفقتين', 'صفقات').replace('صفقة واحد', 'صفقة واحدة') : undefined),
    ...(deals.length ? table(`all-deals-${id}`, 'minmax(0,1fr) minmax(0,1fr) 66px minmax(0,1.8fr) minmax(0,1.4fr)', ['الطالب', 'الموقف', 'الباقة', 'السبب والمانع', 'الخطوة الجاية'], deals.map(({ customer, customerPhone, qc }) => [
      <Student name={customer} phone={customerPhone} />, <><span className="block">{DEALS.find((d) => d.key === qc.deal!.status)!.title}</span>{!!qc.deal!.probability && muted(`احتمال ${qc.deal!.probability}%`)}</>, small(PACKAGES[qc.packageDiscussed ?? '']?.name ?? '—'),
      <span className="text-xs">{humanize(qc.deal!.reason)}{qc.deal!.blocker && <span className="block text-report-muted">المانع: {humanize(qc.deal!.blocker)}</span>}</span>, small(qc.nextStep?.defined ? humanize(qc.nextStep.description) : <span className="font-medium text-danger">مفيش خطوة جاية</span>),
    ]), [0, 1, 2, 3, 4]) : [empty('مفيش صفقات في الفترة دي.')]),
    ...(rep ? [
      heading('أسئلة من غير إجابة صح', rep.questions.length ? undefined : 'كل الأسئلة اترد عليها'),
      ...(rep.questions.length ? table(`questions-${id}`, 'minmax(0,1fr) minmax(0,2fr) minmax(0,1fr) minmax(0,1.8fr)', ['الطالب', 'السؤال', 'اللي حصل', 'رد السيلز'], rep.questions.flatMap((q) => parts(q.salesReply || '—', 700).map((reply, i) => [
        i ? muted('تكملة') : <bdi className="block truncate font-medium">{q.customer}</bdi>, i ? '' : small(q.question), i ? '' : <><span className="block text-xs font-medium text-danger">{UNANSWERED[q.status] ?? 'محتاج مراجعة'}</span>{!q.inPlaybook && muted('مش في الـ Playbook')}</>, small(reply),
      ])), [0, 1, 2, 3]) : []),
      ...(rep.monthly.length ? [heading('تقييمه في الشهر ده', 'التقييم اليومي المحفوظ'), ...table(`month-${id}`, '110px 60px 74px 66px 60px minmax(0,1fr)', ['اليوم', 'التقييم', 'طلاب جداد', 'متابعات', 'شاتات', 'أهم فرصة تطوير'], rep.monthly.map((m) => [
        small(dayShort(m.date)), <Score value={m.score} />, num(m.leads), num(m.followups), num(m.conversations), small(humanize(m.improvement) || '—'),
      ]), [0, 5], true)] : []),
      ...(rep.voices.length ? [heading('الفويسات', `${count(rep.voices.length, 'فويس', 'فويسين', 'فويسات')}، المسيء الأول`), ...table(`voices-${id}`, 'minmax(0,1fr) minmax(0,1fr) 44px minmax(0,3.2fr)', ['الوقت', 'الطالب', 'المدة', 'الكلام'], rep.voices.flatMap((v) => parts(v.transcript || 'لسه متفرّغش.').map((text, i) => [
        i ? muted('تكملة') : <><span className="block text-xs">{at(v)}</span>{muted(`من ${who(v.sender)}`)}</>, i ? '' : <Student name={v.customerName} phone={v.customerPhone} />, i || !v.durationSec ? '' : small(length(v.durationSec)),
        <span className="text-xs">{!i && v.abusive && <span className="block font-medium text-danger">كلام مسيء{v.abuseReason ? `: ${humanize(v.abuseReason)}` : ''}</span>}{text}{!i && v.tone && <span className="block text-report-muted">نبرة الصوت: {humanize(v.tone)}</span>}</span>,
      ])), [0, 1, 3])] : []),
    ] : []),
    ...(chats.length ? [heading('الشاتات بالتفصيل', 'الأقل تقييم الأول', 28), ...chats.flatMap(chatBlocks)] : []),
  ];
}

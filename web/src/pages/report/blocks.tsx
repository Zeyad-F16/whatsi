import { brief, dayState, daysCount, type Attendance, type AttendanceRep } from '../../lib/attendance';
import { buildAttention } from '../../lib/attention';
import { cairoDay, chatsCount, count, dayName, dayShort, duration, num, shiftDay } from '../../lib/format';
import { AXES, DEALS, PACKAGES, TRAINING, VIOLATIONS, humanize } from '../../lib/labels';
import { average, axisShares, groupReps, isCritical, isScorable, noNextStep, type Activity, type Chat } from '../../lib/qc';
import { PageLink, type Block } from './Paper';
import { repDetail, teamDetail, type FullRep } from './detail';
import { Hero, Score, heading, table } from './parts';

export type Data = { chats: Chat[]; activity: Activity; attendance: Attendance; range: { from: string; to: string }; periodLabel: string; full: boolean };

const ATTENTION = 12;
const students = (n: number) => count(n, 'طالب', 'طالبين', 'طلاب');
const reply = (r: Activity['response']['perAccount'][string] | undefined) => duration(r?.firstReply.medianSeconds ?? r?.repeatedReplies.medianSeconds);
const won = (chats: Chat[]) => {
  const deals = chats.filter((c) => c.qc.deal?.status === 'committed');
  return { count: deals.length, value: deals.reduce((sum, c) => sum + (PACKAGES[c.qc.packageDiscussed ?? '']?.price ?? 0), 0) };
};
const money = (value: number) => (value ? `${num(value)} جنيه` : undefined);

function Title({ title, period }: { title: string; period: string }) {
  return <div className="pb-5"><h1 className="text-xl font-semibold text-report-navy">{title}</h1><p className="text-report-muted">{period}</p></div>;
}

/** عمود لكل يوم بلون مستواه. اليوم اللي مفيهوش تقييم بيفضل فاضي. */
function DayBars({ chats, range }: { chats: Chat[]; range: Data['range'] }) {
  const days: { day: string; score: number | null; chats: number }[] = [];
  for (let day = range.from; day <= range.to; day = shiftDay(day, 1)) {
    const own = chats.filter((c) => cairoDay(c.lastAt) === day);
    days.push({ day, score: average(own), chats: own.length });
  }
  const wide = days.length <= 7;
  return (
    <div className="flex items-end gap-2 border-b border-report-line">
      {days.map((d) => (
        <div key={d.day} className="flex-1 text-center">
          <p className="text-xs"><Score value={d.score} /></p>
          <div className="mx-auto mt-1 max-w-14 rounded-t-sm bg-report-blue" style={{ height: (d.score ?? 0) * 0.7 }} />
          <p className="-mb-6 pt-1.5 text-xs whitespace-nowrap text-report-muted">{wide ? dayName(d.day) : Number(d.day.slice(8))}</p>
        </div>
      ))}
    </div>
  );
}

/** صف لكل سيلز، للترتيب في التقرير ولملف الـ Excel. */
export function repRows({ chats, activity, attendance }: Pick<Data, 'chats' | 'activity' | 'attendance'>) {
  const scored = groupReps(chats);
  const ids = [...new Set([...scored.map((r) => r.id), ...attendance.reps.filter((r) => r.totals.daysWorked || r.totals.absentDays).map((r) => r.accountId)])];
  return ids.map((id) => {
    const qc = scored.find((r) => r.id === id);
    const shift = attendance.reps.find((r) => r.accountId === id) as FullRep | undefined;
    return { id, name: qc?.name ?? shift?.accountName ?? '', chats: qc?.chats ?? [], score: qc?.score ?? null, critical: qc?.critical ?? 0, response: activity.response.perAccount[id], shift, won: won(qc?.chats ?? []) };
  }).sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
}

export function teamBlocks(data: Data): Block[] {
  const { chats, activity, attendance, range, periodLabel, full } = data;
  const deals = won(chats);
  const waiting = activity.response.total.pendingSalesReplyCount;
  const reps = repRows(data);
  const attention = buildAttention(chats, activity);

  return [
    { node: <Title title={full ? 'التقرير التفصيلي لفريق المبيعات' : 'تقرير أداء فريق المبيعات'} period={periodLabel} /> },
    { node: (
      <Hero score={average(chats)} label="متوسط تقييم الفريق" note={`من ${chatsCount(chats.filter(isScorable).length)}`} facts={[
        { value: num(activity.stats.chats), label: 'طلاب اتكلموا مع الفريق' },
        { value: num(activity.stats.leadCount), label: 'طلاب جداد' },
        { value: num(deals.count), label: 'صفقات شبه مقفولة', note: money(deals.value) },
        { value: num(waiting), label: 'طلاب مستنيين رد' },
      ]} />
    ) },
    heading('ترتيب السيلز', 'من الأعلى تقييم للأقل'),
    ...table('reps', '24px minmax(0,1.5fr) 62px 54px minmax(0,1fr) 58px 58px 52px minmax(0,1.15fr) 40px', ['', 'السيلز', 'التقييم', 'الشاتات', 'بيرد في', 'مستنيين', 'غلط خطير', 'صفقات', 'الحضور', 'صفحة'],
      reps.map((r, i) => {
        const t = r.shift?.totals;
        const cuts = t ? [t.absentDays && `غياب ${daysCount(t.absentDays)}`, t.lateDays && `تأخير ${brief(t.lateMin)}`].filter(Boolean) : [];
        return [
          <span className="text-report-muted tabular-nums">{i + 1}</span>, <span className="font-medium">{r.name}</span>, <Score value={r.score} />, num(r.chats.length), <span className="text-xs">{reply(r.response)}</span>,
          num(r.response?.pendingSalesReplyCount ?? 0), <span className={r.critical ? 'font-medium text-danger' : 'text-report-muted'}>{num(r.critical)}</span>, num(r.won.count),
          <span className="text-xs">{!t ? '—' : cuts.length ? cuts.map((c) => <span key={String(c)} className="block">{c}</span>) : 'ملتزم'}</span>, <PageLink to={`rep-${r.id}`} />,
        ];
      }), [1]),
    ...(range.from === range.to ? [] : [heading('التقييم يوم بيوم', 'متوسط شاتات كل يوم من 100'), { node: <div className="pb-7"><DayBars chats={chats} range={range} /></div> }]),
    heading('محتاج تدخّل دلوقتي', !full && attention.length > ATTENTION ? `أهم ${ATTENTION} من ${num(attention.length)}` : undefined),
    ...(attention.length ? table('attention', 'minmax(0,1.2fr) minmax(0,1fr) minmax(0,1fr) minmax(0,2fr)', ['المشكلة', 'الطالب', 'السيلز', 'آخر كلام'], attention.slice(0, full ? undefined : ATTENTION).map((a) => [
      <span className={`font-medium ${a.danger ? 'text-danger' : 'text-warning'}`}>{a.title}</span>, <bdi className="block truncate">{a.student || 'رقم غير معروف'}</bdi>, a.rep, <span className="line-clamp-2 text-xs">«{a.quote}»</span>,
    ]), [0, 1, 2, 3]) : [{ node: <p className="text-report-muted">مفيش حاجة محتاجة تدخّل في الفترة دي.</p> }]),
    ...(full ? teamDetail(reps.flatMap((r) => r.shift ?? []), attendance.policy) : []),
  ];
}

function Skills({ own, team }: { own: Chat[]; team: Chat[] }) {
  const teamShares = axisShares(team);
  const rows = axisShares(own).map((share, i) => ({ ...AXES[i], share, team: teamShares[i] })).sort((a, b) => (a.share ?? 101) - (b.share ?? 101));
  return (
    <ul className="grid grid-cols-2 gap-x-8 gap-y-3">
      {rows.map((r) => (
        <li key={r.key}>
          <p className="mb-1.5 flex justify-between text-xs"><span>{r.title}</span><Score value={r.share} /></p>
          <div className="relative h-2 rounded-full bg-report-tint">
            <div className={`h-full rounded-full ${r.share !== null && r.share < 45 ? 'bg-mark-bad' : 'bg-report-blue'}`} style={{ width: `${r.share ?? 0}%` }} />
            {r.team !== null && <span className="absolute -inset-y-1 w-0.5 rounded-full bg-report-navy" style={{ insetInlineStart: `${r.team}%` }} />}
          </div>
        </li>
      ))}
    </ul>
  );
}

function Shift({ rep }: { rep: AttendanceRep }) {
  const t = rep.totals;
  const cells = [
    ['شغل فعلي', brief(t.shiftWorkMin), ''], ['تأخير', t.lateDays ? brief(t.lateMin) : '—', t.lateDays ? 'text-danger' : ''], ['تكاسل', t.slackDays ? brief(t.slackMin) : '—', t.slackDays ? 'text-danger' : ''],
    ['غياب', t.absentDays ? daysCount(t.absentDays) : '—', t.absentDays ? 'text-danger' : ''], ['بونص', t.bonusDays ? brief(t.bonusMin) : '—', ''], ['أوفر تايم', t.overtimeDays ? brief(t.overtimeMin) : '—', ''],
  ];
  return (
    <div className="rounded-md border border-report-line">
      <dl className="grid grid-cols-6 divide-x divide-report-line">
        {cells.map(([label, value, tone]) => <div key={label} className="px-3 py-2.5 text-center"><dd className={`font-semibold tabular-nums ${tone}`}>{value}</dd><dt className="mt-0.5 text-xs text-report-muted">{label}</dt></div>)}
      </dl>
      {rep.days.length > 1 && rep.days.length <= 7 && (
        <ul className="flex border-t border-report-line">
          {rep.days.map((d) => { const s = dayState(d); return <li key={d.date} className="flex-1 px-1 py-2 text-center text-xs"><span className="block text-report-muted">{dayName(d.date)}</span><span className={`block font-medium ${s.tone === 'danger' ? 'text-danger' : s.tone === 'warning' ? 'text-warning' : s.tone === 'good' ? 'text-success' : 'text-report-muted'}`}>{s.label}</span></li>; })}
        </ul>
      )}
    </div>
  );
}

export function repBlocks(id: string, { chats, activity, attendance, periodLabel, full }: Data, alone: boolean): Block[] {
  const own = chats.filter((c) => c.accountId === id);
  const shift = attendance.reps.find((r) => r.accountId === id);
  const name = own[0]?.accountName ?? shift?.accountName ?? '';
  const response = activity.response.perAccount[id];
  const score = average(own);
  const team = average(chats);
  const several = new Set(chats.filter(isScorable).map((c) => c.accountId)).size > 1;
  const gap = score !== null && team !== null && several ? score - team : null;
  const deals = won(own);

  const byCode = new Map<string, { chat: Chat; v: NonNullable<Chat['qc']['violations']>[number] }[]>();
  for (const chat of own) for (const v of chat.qc.violations ?? []) byCode.set(v.code, [...(byCode.get(v.code) ?? []), { chat, v }]);
  const problems = [...byCode].map(([code, list]) => ({ code, times: list.length, ...(list.find((x) => x.v.betterReply) ?? list[0]) })).sort((a, b) => b.times - a.times).slice(0, 3);
  const strengths = [...new Set(own.filter(isScorable).sort((a, b) => b.score! - a.score!).flatMap((c) => c.qc.strengths ?? []).filter(Boolean))].slice(0, 3);
  const order = DEALS.map((d) => d.key);
  const open = own.filter((c) => ['committed', 'waiting_family', 'negotiating'].includes(c.qc.deal?.status ?? '')).sort((a, b) => order.indexOf(a.qc.deal!.status) - order.indexOf(b.qc.deal!.status));

  const blocks: Block[] = [
    { newPage: true, id: `rep-${id}`, node: <Title title={alone && full ? `التقرير التفصيلي لـ ${name}` : alone ? `تقرير أداء ${name}` : name} period={`${periodLabel}${shift ? `، ميعاده من ${shift.schedule.startLabel} لـ ${shift.schedule.endLabel}` : ''}`} /> },
    { node: (
      <Hero score={score} label="التقييم" note={gap === null ? `من ${chatsCount(own.filter(isScorable).length)}` : gap === 0 ? 'زي متوسط الفريق' : `${gap > 0 ? 'أعلى' : 'أقل'} من متوسط الفريق بـ ${Math.abs(gap)}`} facts={[
        { value: num(own.length), label: 'شاتات متقيّمة' },
        { value: reply(response), label: 'المعتاد لأول رد' },
        { value: num(deals.count), label: 'صفقات شبه مقفولة', note: money(deals.value) },
        { value: num(response?.pendingSalesReplyCount ?? 0), label: 'طلاب مستنيين رد' },
      ]} />
    ) },
    ...(shift ? [heading('الحضور', `اشتغل ${num(shift.totals.daysWorked)} من ${daysCount(shift.totals.workDays)}`), { node: <Shift rep={shift} /> }] : []),
    ...(score === null ? [] : [heading('المهارات', several ? 'الأضعف الأول، والعلامة الكحلي متوسط الفريق' : 'الأضعف الأول، من 100'), { node: <Skills own={own} team={several ? chats : []} /> }]),
    ...(problems.length ? [heading('محتاج يتصلح', [[own.filter(isCritical).length, 'فيها غلطة خطيرة'], [own.filter(noNextStep).length, 'من غير خطوة جاية']].filter(([n]) => n).map(([n, label]) => `${chatsCount(n as number)} ${label}`).join('، ') || undefined)] : []),
    ...problems.map(({ code, times, chat, v }, i): Block => ({ gap: i ? 10 : 0, node: (
      <div className="rounded-md border border-report-line px-4 py-3">
        <p className="flex justify-between gap-3"><span className="font-medium">{VIOLATIONS[code] ?? 'مخالفة'}</span><span className="shrink-0 text-xs text-report-muted">{count(times, 'مرة', 'مرتين', 'مرات').replace('مرة واحد', 'مرة واحدة')}</span></p>
        {TRAINING[code] && <p className="text-xs text-report-muted">يتدرب على: {TRAINING[code]}</p>}
        <div className={`mt-2 grid gap-3 text-xs ${v.betterReply ? 'grid-cols-2' : ''}`}>
          <p className="rounded-sm bg-report-tint px-3 py-2"><span className="block text-report-muted">{v.quoteFrom === 'customer' ? 'الطالب سأل' : 'قال'}، في شات <bdi>{chat.customer || chat.customerPhone}</bdi></span>«{v.quote}»</p>
          {v.betterReply && <p className="rounded-sm bg-success-soft px-3 py-2 text-success"><span className="block">الأصح</span>«{v.betterReply}»</p>}
        </div>
      </div>
    ) })),
    ...(strengths.length ? [heading('بيعمل كويس'), { node: <ul className="list-disc space-y-1.5 ps-5 marker:text-report-blue">{strengths.map((s) => <li key={s}>{humanize(s)}</li>)}</ul> }] : []),
    ...(open.length && !full ? [heading('الصفقات المفتوحة', students(open.length)), ...table(`deals-${id}`, 'minmax(0,1fr) minmax(0,1fr) minmax(0,1fr) minmax(0,2fr)', ['الطالب', 'الموقف', 'الباقة', 'الخطوة الجاية'], open.map((c) => [
      <bdi className="block truncate font-medium">{c.customer || c.customerPhone}</bdi>, DEALS.find((d) => d.key === c.qc.deal!.status)?.title, PACKAGES[c.qc.packageDiscussed ?? '']?.name ?? '—',
      <span className="text-xs">{c.qc.nextStep?.defined ? humanize(c.qc.nextStep.description) : <span className="font-medium text-danger">مفيش خطوة جاية</span>}</span>,
    ]), [0, 1, 2, 3])] : []),
    ...(full ? repDetail(shift as FullRep | undefined, id, own, response) : []),
  ];
  return alone ? blocks : blocks.map((b) => ({ ...b, section: name }));
}

export const reportName = (scope: string, range: Data['range']) => `تقرير ${scope} ${range.from === range.to ? dayShort(range.from) : `${dayShort(range.from)} - ${dayShort(range.to)}`}`;

import { ArrowRight } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { Avatar, Box, Empty, LoadError, Loading, Pill, Skeleton } from '../components/Box';
import { IconButton } from '../components/Button';
import { DayChart } from '../components/DayChart';
import { Filters } from '../components/Filters';
import { Bar, ScoreRing } from '../components/Meters';
import { EASE, GLIDE, Num, Reveal, Segmented, useSeen } from '../components/Motion';
import { OfflineNotice, PendingNotice } from '../components/Notices';
import { Arrow, ScoreCard } from '../components/ScoreCard';
import { SpeedDonut, typicalReply } from '../components/SpeedDonut';
import { periodRange, rangeLabel, useFilters } from '../lib/filters';
import { cairoDay, chatsCount, count, dayShort, duration, num, shiftDay } from '../lib/format';
import { AXES, PACKAGES, TRAINING, VIOLATIONS, humanize } from '../lib/labels';
import { average, axisShares, band, groupReps, isScorable, noNextStep, type Activity, type Chat, type RepResponse } from '../lib/qc';
import { useApi } from '../lib/useApi';
import { useHeld } from '../lib/useHeld';
import { useLive } from '../lib/useLive';

type Account = { id: string; name: string };
type Rep = ReturnType<typeof groupReps>[number];
type SavedDay = { account_id: string; score_date: string; overall_score: number; improvement: string | null; lead_count: number; followup_count: number; conversation_count: number };
type ToChats = (params?: Record<string, string>) => string;

const speedBand = (seconds: number | null) => (seconds === null ? null : seconds <= 300 ? { tone: 'good', label: 'سريع' } as const : seconds <= 1800 ? { tone: 'neutral', label: 'مقبول' } as const : { tone: 'warning', label: 'بطيء' } as const);
const waitingCount = (n: number) => count(n, 'طالب', 'طالبين', 'طلاب');

/* ————— مقارنة الفريق ————— */

/** 3 كروت في الصف، وآخر صفين بيتقسموا عشان ميفضلش مكان فاضي. */
const cardSpan = (i: number, total: number) => (total === 1 ? 'md:col-span-2 xl:col-span-6' : i >= total - [0, 4, 2][total % 3] ? 'xl:col-span-3' : 'xl:col-span-2');

function RepCard({ rep, response, onOpen }: { rep: Rep; response: RepResponse | undefined; onOpen: () => void }) {
  const waiting = response?.pendingSalesReplyCount ?? 0;
  return (
    <button type="button" onClick={onOpen} className="group flex h-full w-full flex-col rounded-lg bg-surface p-5 text-start shadow-card transition-shadow hover:shadow-pop sm:p-6">
      <span className="flex w-full items-center gap-4">
        <ScoreRing score={rep.score} large />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-base font-medium">{rep.name}</span>
          <span className="block text-muted">{rep.chats.length ? band(rep.score).label : 'مفيش شاتات متقيّمة'}</span>
        </span>
        <Arrow />
      </span>
      <span className="mt-5 block flex-1">
        <span className="block text-xs text-muted">{rep.top ? 'يتدرب على' : 'المخالفات'}</span>
        <span className="mt-0.5 block">{rep.top ? TRAINING[rep.top.code] ?? VIOLATIONS[rep.top.code] : rep.chats.length ? 'مفيش مخالفات في الفترة دي.' : 'مفيش كلام كفاية للحكم في الفترة دي.'}</span>
      </span>
      <span className="mt-5 grid w-full grid-cols-3 gap-3">
        <span><span className="block text-base font-medium tabular-nums">{num(rep.chats.filter(isScorable).length)}</span><span className="block text-xs text-muted">شات كفاية للحكم</span></span>
        <span><span className="block text-base font-medium tabular-nums">{duration(typicalReply(response))}</span><span className="block text-xs text-muted">بيرد في</span></span>
        <span><span className={`block text-base font-medium tabular-nums ${waiting ? 'text-warning' : ''}`}>{response ? num(waiting) : '—'}</span><span className="block text-xs text-muted">مستني رد</span></span>
      </span>
    </button>
  );
}

const cell = (share: number | null) => (share === null ? 'text-muted' : share >= 80 ? 'bg-mark text-on-action' : share >= 65 ? 'bg-mark-3 text-ink' : share >= 45 ? 'bg-track text-ink' : 'bg-danger-soft font-medium text-danger');

/** كل سيلز قدام كل مهارة. الأحمر هو اللي محتاج تدريب. */
function SkillMap({ reps, onOpen }: { reps: Rep[]; onOpen: (id: string) => void }) {
  const seen = useSeen();
  return (
    <>
      <div className="relative overflow-x-auto">
        <table className="w-full min-w-184 table-fixed border-separate border-spacing-1">
          <thead>
            <tr className="text-xs text-muted"><th className="sticky start-0 z-10 w-28 bg-surface text-start font-normal sm:w-36"><span className="sr-only">السيلز</span></th>{AXES.map((a) => <th key={a.key} scope="col" className="px-1 pb-2 align-bottom font-normal">{a.title}</th>)}</tr>
          </thead>
          <tbody>
            {reps.map((r, row) => (
              <tr key={r.id}>
                <th scope="row" className="sticky start-0 z-10 bg-surface text-start font-medium"><button type="button" onClick={() => onOpen(r.id)} className="max-w-full truncate rounded-sm pointer-coarse:h-11 underline-offset-4 hover:underline">{r.name}</button></th>
                {axisShares(r.chats).map((share, i) => (
                  <motion.td key={AXES[i].key} className={`h-11 rounded-sm text-center tabular-nums transition-colors duration-300 ${cell(share)}`} initial={{ opacity: 0, scale: 0.85 }} animate={seen ? { opacity: 1, scale: 1 } : undefined} transition={{ duration: 0.35, ease: EASE, delay: row * 0.04 + i * 0.025 }}>{share ?? '—'}</motion.td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="mt-4 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted">
        {[['bg-mark', '80 أو أكتر'], ['bg-mark-3', 'من 65 لـ 79'], ['bg-track', 'من 45 لـ 64'], ['bg-mark-bad', 'أقل من 45']].map(([dot, label]) => <li key={label} className="flex items-center gap-2"><span className={`size-2 rounded-full ${dot}`} />{label}</li>)}
      </ul>
    </>
  );
}

/* ————— صفحة السيلز ————— */

function Skills({ own, team }: { own: Chat[]; team: Chat[] }) {
  const seen = useSeen();
  const teamShares = axisShares(team);
  const rows = axisShares(own).map((share, i) => ({ ...AXES[i], share, team: teamShares[i] })).sort((a, b) => (a.share ?? 101) - (b.share ?? 101));
  return (
    <>
      <ul className="grid flex-1 content-between gap-x-10 gap-y-4 md:grid-cols-2">
        {rows.map((r) => (
          <motion.li key={r.key} layout="position" transition={GLIDE}>
            <p className="mb-2 flex justify-between gap-3"><span>{r.title}</span><span className={`shrink-0 tabular-nums ${r.share === null ? 'text-muted' : r.share < 45 ? 'font-medium text-danger' : 'font-medium'}`}>{r.share === null ? 'مش متقيّم' : <Num value={r.share} />}</span></p>
            <span aria-hidden="true" className="relative block">
              <Bar share={(r.share ?? 0) / 100} />
              {r.team !== null && <motion.span className="absolute -inset-y-1 w-0.5 rounded-full bg-mark-2 outline-2 outline-surface" initial={{ opacity: 0, right: '0%' }} animate={{ opacity: seen ? 1 : 0, right: `${seen ? r.team : 0}%` }} transition={{ duration: 0.9, ease: EASE }} />}
            </span>
            {r.team !== null && <span className="sr-only">متوسط الفريق {r.team}</span>}
          </motion.li>
        ))}
      </ul>
      {team.length > 0 && <p className="mt-5 flex items-center gap-2 text-xs text-muted"><span aria-hidden="true" className="h-3 w-0.5 rounded-full bg-mark-2" />متوسط الفريق</p>}
    </>
  );
}

function Tile({ value, label, to, danger }: { value: number; label: string; to: string; danger?: boolean }) {
  return (
    <Link to={to} className="group block h-full rounded-lg bg-surface p-5 shadow-card transition-shadow hover:shadow-pop">
      <span className="flex items-center justify-between gap-2 text-muted">{label}<Arrow /></span>
      <span className={`mt-1 block text-2xl font-medium ${danger && value ? 'text-danger' : ''}`}><Num value={value} /></span>
    </Link>
  );
}

function Fixes({ chats, toChats }: { chats: Chat[]; toChats: ToChats }) {
  const problems = useMemo(() => {
    const byCode = new Map<string, { chat: Chat; v: NonNullable<Chat['qc']['violations']>[number] }[]>();
    for (const chat of chats) for (const v of chat.qc.violations ?? []) byCode.set(v.code, [...(byCode.get(v.code) ?? []), { chat, v }]);
    return [...byCode].map(([code, list]) => ({ code, times: list.length, example: list.find((x) => x.v.betterReply) ?? list[0] })).sort((a, b) => b.times - a.times).slice(0, 3);
  }, [chats]);
  if (!problems.length) return <Empty>{chats.length ? 'مفيش مخالفات في الفترة دي.' : 'مفيش شاتات متقيّمة في الفترة دي. اختار فترة أطول.'}</Empty>;
  return (
    <ol className="space-y-6">
      {problems.map(({ code, times, example: { chat, v } }) => (
        <li key={code} className="border-t border-line pt-6 first:border-0 first:pt-0">
          <p className="flex items-baseline justify-between gap-3"><span className="text-base font-medium">{VIOLATIONS[code] ?? 'مخالفة'}</span>
            <Link to={toChats({ show: `code:${code}` })} className="shrink-0 rounded-sm text-muted underline-offset-4 pointer-coarse:-my-3 pointer-coarse:py-3 transition-colors hover:text-ink hover:underline">{count(times, 'مرة', 'مرتين', 'مرات').replace('مرة واحد', 'مرة واحدة')}</Link></p>
          {TRAINING[code] && <p className="mt-0.5"><span className="text-muted">يتدرب على: </span>{TRAINING[code]}</p>}
          <div className="mt-3 grid gap-2 md:grid-cols-2">
            <Link to={toChats({ chat: chat.chatId, chatRep: chat.accountId })} className="rounded-md bg-subtle px-3.5 py-2.5 transition-colors hover:bg-track">
              <span className="block text-xs text-muted">{v.quoteFrom === 'customer' ? 'الطالب سأل' : 'قال'}، في شات <bdi>{chat.customer || chat.customerPhone}</bdi></span>«{v.quote}»
            </Link>
            {v.betterReply && <p className="rounded-md bg-success-soft px-3.5 py-2.5 text-success"><span className="block text-xs">الأصح</span>«{v.betterReply}»</p>}
          </div>
        </li>
      ))}
    </ol>
  );
}

function Strong({ chats }: { chats: Chat[] }) {
  // من أحسن الشاتات الأول.
  const strengths = [...new Set(chats.filter(isScorable).sort((a, b) => b.score! - a.score!).flatMap((c) => c.qc.strengths ?? []).filter(Boolean))].slice(0, 4);
  const packs = Object.entries(PACKAGES).map(([key, p]) => ({ ...p, key, chats: chats.filter((c) => c.qc.packageDiscussed === key).length }));
  const offered = packs.reduce((sum, p) => sum + p.chats, 0);
  return (
    <>
      {strengths.length ? <ul className="space-y-2.5">{strengths.map((s) => <li key={s}>{humanize(s)}</li>)}</ul> : <p className="text-muted">لسه مفيش نقطة قوة واضحة في الفترة دي.</p>}
      <h3 className="mt-8 mb-4 text-base font-medium">الباقات اللي عرضها</h3>
      {offered ? (
        <ul className="space-y-4">{packs.map((p) => <li key={p.key}><p className="mb-1.5 flex justify-between gap-3"><span>{p.name} <span className="text-muted">{num(p.price)} جنيه</span></span><span className="shrink-0 text-muted">{chatsCount(p.chats)}</span></p><Bar share={p.chats / offered} className="h-1.5" /></li>)}</ul>
      ) : <p className="text-muted">معرضش باقات في الفترة دي.</p>}
    </>
  );
}

function Waiting({ response, toChats }: { response: RepResponse; toChats: ToChats }) {
  const seenTotal = response.pendingSalesReplyCount - response.pendingUnseenCount;
  const [tab, setTab] = useState<'unseen' | 'seen'>(response.pendingUnseenCount ? 'unseen' : 'seen');
  const items = response.pending.filter((p) => p.unseen === (tab === 'unseen'));
  const total = tab === 'unseen' ? response.pendingUnseenCount : seenTotal;
  if (!response.pendingSalesReplyCount) return <Empty>مفيش طالب مستني رد.</Empty>;
  return (
    <>
      <Segmented label="المستنيين" value={tab} onChange={setTab} className="mb-3 flex w-fit bg-subtle"
        options={[{ value: 'unseen', label: 'متفتحتش', extra: <span className="ms-2 opacity-70">{num(response.pendingUnseenCount)}</span> }, { value: 'seen', label: 'اتقرت ومتردش عليها', extra: <span className="ms-2 opacity-70">{num(seenTotal)}</span> }]} />
      {!items.length ? <Empty>{tab === 'unseen' ? 'كل الرسايل اتفتحت.' : 'كل رسالة اتقرت اترد عليها.'}</Empty> : (
        <motion.ul key={tab} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25 }} tabIndex={0} aria-label="الطلاب المستنيين" className="-mx-2 max-h-84 overflow-y-auto">
          {items.map((p) => (
            <li key={p.chatId}>
              <Link to={toChats({ chat: p.chatId, chatRep: response.accountId })} className="flex items-center gap-3 rounded-md px-2 py-2.5 transition-colors hover:bg-subtle">
                <Avatar name={p.customerName} className="size-10" />
                <span className="min-w-0 flex-1"><bdi className="block truncate font-medium">{p.customerName || p.customerPhone || 'رقم غير معروف'}</bdi><span className="block truncate text-muted">«{p.lastMessage.replace('🎤 ', '') || 'رسالة من غير نص'}»</span></span>
                <Pill tone={p.seconds > 3600 ? 'warning' : 'neutral'}>{p.seconds < 60 ? 'دلوقتي' : `من ${duration(p.seconds)}`}</Pill>
              </Link>
            </li>
          ))}
        </motion.ul>
      )}
      {total > items.length && items.length > 0 && <p className="mt-2 text-xs text-muted">أقدم {num(items.length)} من {num(total)}.</p>}
    </>
  );
}

function MonthTrend({ rows }: { rows: SavedDay[] }) {
  const [picked, setPicked] = useState<string | null>(null);
  const today = cairoDay();
  const byDay = new Map(rows.map((r) => [String(r.score_date).slice(0, 10), r]));
  const days = [];
  for (let day = `${today.slice(0, 8)}01`; day <= today; day = shiftDay(day, 1)) {
    const r = byDay.get(day);
    days.push({ day, score: r ? Number(r.overall_score) : null, chats: Number(r?.conversation_count ?? 0), good: 0, mid: 0, weak: 0,
      details: r ? [['طلاب جداد', num(Number(r.lead_count))], ['متابعات', num(Number(r.followup_count))]] as [string, string][] : undefined });
  }
  const notes = [...byDay].filter(([, r]) => r.improvement).sort(([a], [b]) => (a < b ? 1 : -1));
  const pick = (day: string) => { setPicked(day); document.getElementById(`note-${day}`)?.scrollIntoView({ block: 'nearest' }); };
  return (
    <div className="grid flex-1 gap-8 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <DayChart days={days} from={days[0].day} to={today} mode="score" empty="مفيش تقييم محفوظ" onOpen={pick} />
      <div>
        <h3 className="mb-3 font-medium">أهم فرصة تطوير كل يوم</h3>
        {notes.length ? (
          <ul tabIndex={0} aria-label="فرص التطوير" className="relative -mx-3 max-h-72 overflow-y-auto">
            {notes.map(([day, r]) => (
              <li key={day} id={`note-${day}`} className={`rounded-md px-3 py-2.5 transition-colors duration-300 ${picked === day ? 'bg-track' : ''}`}>
                <p className="flex justify-between gap-3 text-xs text-muted"><span>{dayShort(day)}</span><span className="tabular-nums">{r.overall_score} من 100</span></p>
                <p className="mt-0.5">{humanize(r.improvement)}</p>
              </li>
            ))}
          </ul>
        ) : <p className="text-muted">مفيش ملاحظات محفوظة الشهر ده.</p>}
      </div>
    </div>
  );
}

/* ————— الشاشة ————— */

export function Reps() {
  const { period, rep: repId, update } = useFilters();
  const { version, offline } = useLive();
  const navigate = useNavigate();
  // بيانات الفريق كله دايمًا: صفحة السيلز بتقارن بيها، والتنقل بين السيلز بيبقى فوري.
  const qcNow = useApi<{ chats: Chat[]; pending: number }>(`/qc-chats?refresh=0&days=${period.days}`, version);
  const activityNow = useApi<Activity>(`/activity?period=${period.key}`, version);
  const accounts = useApi<{ accounts: Account[] }>('/accounts');
  const saved = useApi<{ scores: SavedDay[] }>(repId ? `/monthly-scores?accountId=${encodeURIComponent(repId)}` : null, version);
  const loading = qcNow.loading || activityNow.loading;
  const { qc, qcError, activity, activityError } = useHeld({ qc: qcNow.data, qcError: qcNow.error, activity: activityNow.data, activityError: activityNow.error }, !loading);

  const chats = qc?.chats;
  const reps = useMemo<Rep[]>(() => {
    const scored = groupReps(chats ?? []);
    const rest = (accounts.data?.accounts ?? []).filter((a) => !scored.some((r) => r.id === a.id));
    return [...scored, ...rest.map((a) => ({ id: a.id, name: a.name, chats: [], score: null, critical: 0, top: undefined as unknown as Rep['top'] }))];
  }, [chats, accounts.data]);
  const rep = repId ? reps.find((r) => r.id === repId) : undefined;
  const ready = chats && (accounts.data || accounts.error);

  const open = (id: string | null) => { update({ rep: id }); window.scrollTo(0, 0); };
  const toChats: ToChats = (extra = {}) => `/chats?${new URLSearchParams({ ...(period.key === 'today' ? {} : { period: period.key }), ...(repId ? { rep: repId } : {}), ...extra })}`;
  const wait = (retry: () => void, error: string, tall = 'min-h-64'): ReactNode => (error ? <LoadError message={error} onRetry={retry} /> : <Loading text="جاري التحميل" className={tall} />);

  const team = average(chats ?? []);
  const gap = rep && rep.score !== null && team !== null ? rep.score - team : null;
  const comparable = reps.filter((r) => r.score !== null).length > 1;
  const response = rep && activity ? activity.response.perAccount[rep.id] : undefined;
  const replies = response ? response.firstReply.count + response.repeatedReplies.count : 0;
  const fast = response ? (response.firstReply.buckets[0] ?? 0) + (response.repeatedReplies.buckets[0] ?? 0) : 0;
  const speed = speedBand(typicalReply(response));

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          {repId && <IconButton label="رجوع لكل السيلز" className="-ms-2" onClick={() => open(null)}><ArrowRight size={20} /></IconButton>}
          <div>
            <h1 className="text-xl font-medium">{rep?.name ?? 'السيلز'}</h1>
            <p className="text-muted">{rangeLabel(periodRange(period.key))}</p>
          </div>
        </div>
        <Filters report period={period.key} rep={repId} reps={accounts.data?.accounts ?? []} onChange={(c) => update(c)} />
      </header>
      {(offline || (qcError && chats) || (activityError && activity)) && <OfflineNotice />}
      <PendingNotice key={period.key} pending={qc?.pending ?? 0} query={`days=${period.days}`} />

      {!ready ? (
        qcError ? <Box title="السيلز" className="mt-6"><LoadError message={qcError} onRetry={qcNow.retry} /></Box>
          : <div role="status" className="mt-6 grid gap-4 md:grid-cols-2 xl:grid-cols-3"><span className="sr-only">جاري تحميل السيلز</span>{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-52 rounded-lg" />)}</div>
      ) : (
        <div inert={loading} className={`mt-6 transition-opacity duration-200 ${loading ? 'opacity-60 delay-200' : ''}`}>
          <AnimatePresence mode="wait" initial={false}>
            {!repId ? (
              <motion.div key="team" exit={{ opacity: 0 }} transition={{ duration: 0.12 }}>
                {reps.length ? (
                  <>
                    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-6">
                      {reps.map((r, i) => <motion.div key={r.id} className={cardSpan(i, reps.length)} layout="position" transition={GLIDE}><Reveal order={i} className="h-full"><RepCard rep={r} response={activity?.response.perAccount[r.id]} onOpen={() => open(r.id)} /></Reveal></motion.div>)}
                    </div>
                    <Box title={reps.length > 1 ? 'كل واحد محتاج إيه' : 'المهارات'} note="متوسط كل مهارة من 100" className="mt-4">{chats.some(isScorable) ? <SkillMap reps={reps.filter((r) => r.chats.some(isScorable))} onOpen={open} /> : <Empty>مفيش شاتات فيها كلام كفاية للحكم في الفترة دي. اختار فترة أطول.</Empty>}</Box>
                  </>
                ) : <Box title="مفيش سيلز"><p className="text-muted">مفيش سيلز متضافين لحسابك. اطلب من الإدارة تضيفهم.</p></Box>}
              </motion.div>
            ) : !rep ? (
              <motion.div key="missing" exit={{ opacity: 0 }} transition={{ duration: 0.12 }}><Box title="السيلز ده مش موجود"><p className="text-muted">اختار سيلز تاني من فوق، أو ارجع لكل السيلز.</p></Box></motion.div>
            ) : (
              <motion.div key="rep" exit={{ opacity: 0 }} transition={{ duration: 0.12 }} className="grid grid-cols-2 gap-4 xl:grid-cols-12">
                <Reveal className="col-span-2 xl:col-span-4">
                  <ScoreCard title="تقييم السيلز" score={rep.score} onClick={() => void navigate(toChats({ show: 'scored' }))}
                    note={gap === null ? 'في الفترة دي' : !comparable ? `من ${chatsCount(rep.chats.filter(isScorable).length)}` : gap === 0 ? 'زي متوسط الفريق' : `${gap > 0 ? 'أعلى' : 'أقل'} من متوسط الفريق بـ ${Math.abs(gap)}`} />
                </Reveal>
                <Box title="المهارات" note="الأضعف الأول، من 100" order={1} className="col-span-2 xl:col-span-8">
                  {rep.score === null ? <Empty>مفيش شات فيه كلام كفاية للحكم في الفترة دي. اختار فترة أطول.</Empty> : <Skills own={rep.chats} team={comparable ? chats : []} />}
                </Box>

                {([['الشاتات', rep.chats.length, {}], ['غلطة خطيرة', rep.critical, { show: 'critical' }], ['سعر أو باقة غلط', rep.chats.filter((c) => c.qc.priceCorrect === false).length, { show: 'price' }], ['من غير خطوة جاية', rep.chats.filter(noNextStep).length, { show: 'nonext' }]] as const).map(([label, value, extra], i) => (
                  <Reveal key={label} order={i} className="xl:col-span-3"><Tile label={label} value={value} danger={i === 1 || i === 2} to={toChats(extra)} /></Reveal>
                ))}

                <Box title="محتاج يتصلح" className="col-span-2 xl:col-span-8"><Fixes chats={rep.chats} toChats={toChats} /></Box>
                <Box title="بيعمل كويس" order={1} className="col-span-2 xl:col-span-4"><Strong chats={rep.chats} /></Box>

                <Box title="سرعة الرد" note="جوه مواعيد الشغل بس، والهدف أقل من 5 دقايق" className="col-span-2 xl:col-span-4" action={speed && <Pill tone={speed.tone}>{speed.label}</Pill>}>
                  {!activity ? wait(activityNow.retry, activityError) : replies ? <><SpeedDonut response={response} /><p className="mt-5 text-center text-muted">{Math.round((fast / replies) * 100)}% من الردود في أقل من 5 دقايق</p></> : <Empty>مفيش ردود في الفترة دي.</Empty>}
                </Box>
                <Box title="مستنيين رد" note={response?.pendingSalesReplyCount ? `${waitingCount(response.pendingSalesReplyCount)}، الأقدم الأول` : undefined} order={1} className="col-span-2 xl:col-span-8">
                  {!activity ? wait(activityNow.retry, activityError) : response ? <Waiting key={rep.id} response={response} toChats={toChats} /> : <Empty>مفيش طالب مستني رد.</Empty>}
                </Box>

                <Box title="تقييمه في الشهر ده" note="التقييم اليومي المحفوظ" className="col-span-2 xl:col-span-12">
                  {!saved.data ? wait(saved.retry, saved.error) : saved.data.scores.length ? <MonthTrend key={rep.id} rows={saved.data.scores} />
                    : <Empty>لسه مفيش تقييم يومي محفوظ الشهر ده. بيتحفظ لما تقرير اليوم يطلع.</Empty>}
                </Box>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}
    </>
  );
}

import { AnimatePresence, motion } from 'motion/react';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { Avatar, Box, Empty, LoadError, Loading, MoreButton, Pill, Skeleton } from '../components/Box';
import { ChatDetail } from '../components/ChatDetail';
import { ChatList } from '../components/ChatRow';
import { DayChart, type DayPoint } from '../components/DayChart';
import { DealFlow } from '../components/DealFlow';
import { Drawer } from '../components/Drawer';
import { Filters } from '../components/Filters';
import { Bar, Spark } from '../components/Meters';
import { GLIDE, Num, Reveal, Segmented } from '../components/Motion';
import { OfflineNotice, PendingNotice } from '../components/Notices';
import { Arrow, ScoreCard } from '../components/ScoreCard';
import { SpeedDonut, typicalReply } from '../components/SpeedDonut';
import { buildAttention, type AttentionItem } from '../lib/attention';
import { customRange, periodRange, rangeDays, rangeKey, rangeLabel, useFilters } from '../lib/filters';
import { cairoDay, chatsCount, count, dayLong, dayShort, duration, num, shiftDay } from '../lib/format';
import { PACKAGES, VIOLATIONS } from '../lib/labels';
import { CHAT_FILTERS, average, band, groupReps, hasUnanswered, isAtRisk, isCritical, isScorable, noNextStep, topViolations, type Activity, type Chat } from '../lib/qc';
import { useApi } from '../lib/useApi';
import { useHeld } from '../lib/useHeld';
import { useLive } from '../lib/useLive';

type QcChats = { chats: Chat[]; pending: number };
const ATTENTION_SHOWN = 5;
type Day = DayPoint & { critical: number; unanswered: number; noNext: number };

function Metric({ value, of, label, note, danger, points, onClick }: { value: number; of: number; label: string; note: string; danger?: boolean; points: { day: string; value: number; on: boolean }[]; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="group flex h-full w-full items-end justify-between gap-4 rounded-lg bg-surface p-5 text-start shadow-card transition-shadow hover:shadow-pop sm:p-6">
      <span className="min-w-0">
        <span className="flex items-center gap-2 text-muted">{label}<Arrow /></span>
        <span className="mt-2 block text-2xl font-medium"><Num value={value} /></span>
        <span className="block text-xs text-muted">من {chatsCount(of)}</span>
      </span>
      <span className="shrink-0 text-center"><Spark points={points} danger={danger} /><span className="mt-1.5 block text-xs text-muted">{note}</span></span>
    </button>
  );
}

function AttentionList({ items, onOpen }: { items: AttentionItem[]; onOpen: (item: AttentionItem) => void }) {
  return (
    <ul className="-mx-2 space-y-0.5">
      {items.map((item) => (
        <li key={item.key}>
          <button type="button" onClick={() => onOpen(item)} className="flex w-full gap-3 rounded-md px-2 py-2.5 text-start transition-colors hover:bg-subtle">
            <Avatar name={item.student} className="mt-0.5 size-10" />
            <span className="min-w-0 flex-1">
              <span className="flex items-center justify-between gap-2"><bdi className="truncate font-medium">{item.student || 'رقم غير معروف'}</bdi><Pill tone={item.danger ? 'danger' : 'warning'}>{item.title}</Pill></span>
              <span className="mt-0.5 block truncate">«{item.quote}»</span>
              <span className="block truncate text-xs text-muted">مع {item.rep}، {item.time}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function Overview() {
  const navigate = useNavigate();
  const { period, rep, list, chat, chatRep, update } = useFilters();
  const { version, offline } = useLive();
  const repParam = rep ? `&accountId=${encodeURIComponent(rep)}` : '';

  // refresh=0: قراءة بس. من غيرها السيرفر بيبدأ تقييم جديد بمجرد فتح الصفحة.
  const qcNow = useApi<QcChats>(`/qc-chats?refresh=0&days=${period.days}${repParam}`, version);
  const activityNow = useApi<Activity>(`/activity?period=${period.key}${repParam}`, version);
  // الاتجاه: الفترة نفسها لو 7 أيام أو أكتر، وإلا 7 أيام بتخلص في آخر يوم فيها.
  const picked = customRange(period.key);
  const trendDaysNow = picked ? (rangeDays(picked) >= 7 ? period.key : rangeKey(shiftDay(picked.to, -6), picked.to)) : period.key === 'thisMonth' ? 'month' : '7';
  const trendNow = useApi<QcChats>(`/qc-chats?refresh=0&days=${trendDaysNow}${repParam}`, version);
  const accounts = useApi<{ accounts: { id: string; name: string }[] }>('/accounts');
  const [chart, setChart] = useState<'score' | 'chats'>('score');

  // لما الفترة تتغير، أرقام الفترة القديمة بتفضل باهتة لحد ما الجديدة توصل كلها، وبعدين الرسوم تتحرك مرة واحدة.
  const loading = qcNow.loading || activityNow.loading || trendNow.loading;
  const { shown, qcData, qcError, activityData, activityError, trendData, trendError, trendDays } = useHeld({
    shown: period.key, trendDays: trendDaysNow, qcData: qcNow.data, qcError: qcNow.error, activityData: activityNow.data, activityError: activityNow.error, trendData: trendNow.data, trendError: trendNow.error,
  }, !loading);
  const qc = { data: qcData, error: qcError, retry: qcNow.retry };
  const activity = { data: activityData, error: activityError, retry: activityNow.retry };
  const trend = { data: trendData, error: trendError, retry: trendNow.retry };
  const range = periodRange(shown);

  const chats = qc.data?.chats;
  const trendChats = trend.data?.chats;
  const attention = useMemo(() => (chats && activity.data ? buildAttention(chats, activity.data) : null), [chats, activity.data]);
  const reps = useMemo(() => groupReps(chats ?? []), [chats]);
  const days = useMemo(() => {
    const today = cairoDay();
    const span = customRange(trendDays);
    const first = span ? span.from : trendDays === 'month' ? `${today.slice(0, 8)}01` : shiftDay(today, -6);
    const last = span ? span.to : today;
    const out: Day[] = [];
    for (let day = first; day <= last; day = shiftDay(day, 1)) {
      const own = (trendChats ?? []).filter((c) => cairoDay(c.lastAt) === day);
      const scores = own.filter(isScorable).map((c) => c.score ?? 0);
      out.push({ day, score: average(own), chats: own.length, good: scores.filter((s) => s >= 65).length, mid: scores.filter((s) => s >= 45 && s < 65).length, weak: scores.filter((s) => s < 45).length,
        critical: own.filter(isCritical).length, unanswered: own.filter(hasUnanswered).length, noNext: own.filter(noNextStep).length });
    }
    return out;
  }, [trendChats, trendDays]);

  const openList = (key: string) => update({ list: key, chat: null, chatRep: null });
  const openChat = (c: { chatId: string; accountId: string }) => update({ chat: c.chatId, chatRep: c.accountId });
  const openDeals = (extra: Record<string, string>) => void navigate(`/deals?${new URLSearchParams({ ...(period.key === 'today' ? {} : { period: period.key }), ...(rep ? { rep } : {}), ...extra })}`);
  const closeDrawer = () => update({ list: null, chat: null, chatRep: null });

  const listView = (): { title: string; chats: Chat[] } => {
    const all = chats ?? [];
    const [kind, value = ''] = (list ?? '').split(':');
    const simple = CHAT_FILTERS.find((f) => f.key === kind);
    if (simple) return { title: simple.title, chats: all.filter(simple.test) };
    if (kind === 'code') return { title: VIOLATIONS[value] ?? 'مخالفات', chats: all.filter((c) => c.qc.violations?.some((v) => v.code === value)) };
    if (kind === 'rep') return { title: `شاتات ${reps.find((r) => r.id === value)?.name ?? 'السيلز'}`, chats: all.filter((c) => c.accountId === value) };
    if (kind === 'day') return { title: `شاتات ${/^\d{4}-\d{2}-\d{2}$/.test(value) ? dayLong(value) : ''}`, chats: (trendChats ?? []).filter((c) => cairoDay(c.lastAt) === value) };
    return { title: 'كل الشاتات', chats: all };
  };

  const header = (
    <header className="flex flex-wrap items-center justify-between gap-4">
      <div>
        <h1 className="text-xl font-medium">نظرة عامة</h1>
        <p className="text-muted">{rangeLabel(periodRange(period.key))}</p>
      </div>
      <Filters report period={period.key} rep={rep} reps={accounts.data?.accounts ?? []} onChange={(c) => update({ ...c, list: null, chat: null, chatRep: null })} />
    </header>
  );

  if (!chats) {
    return (
      <>
        {header}
        {qc.error ? <Box title="الأرقام" className="mt-5"><LoadError message={qc.error} onRetry={qc.retry} /></Box> : (
          <div role="status" className="mt-5 grid grid-cols-2 gap-4 xl:grid-cols-12">
            <span className="sr-only">جاري تحميل الأرقام</span>
            <Skeleton className="col-span-2 h-96 rounded-lg xl:col-span-4" /><Skeleton className="col-span-2 h-96 rounded-lg xl:col-span-8" />
            {[0, 1, 2].map((i) => <Skeleton key={i} className="col-span-2 h-36 rounded-lg xl:col-span-4" />)}
          </div>
        )}
      </>
    );
  }

  const score = average(chats);
  const scoredCount = chats.filter(isScorable).length;
  const trendScore = average(trendChats ?? []);
  const critical = chats.filter(isCritical).length;
  const unanswered = chats.filter(hasUnanswered).length;
  const noNext = chats.filter(noNextStep).length;
  const shownRange = customRange(shown);
  const short = shownRange ? rangeDays(shownRange) < 7 : !['last7days', 'thisMonth'].includes(shown);
  const diff = short && score !== null && trendScore !== null ? score - trendScore : null;
  const trendSpan = customRange(trendDays);
  const trendName = trendSpan ? `7 أيام لحد ${dayShort(trendSpan.to)}` : 'آخر 7 أيام';
  const scoreNote = score === null ? 'الكلام مش كفاية للحكم' : diff === null ? `من ${chatsCount(scoredCount)}` : diff === 0 ? `زي متوسط ${trendName}` : `${diff > 0 ? 'أعلى' : 'أقل'} من متوسط ${trendName} بـ ${Math.abs(diff)}`;
  const byDay = (key: 'critical' | 'unanswered' | 'noNext') => days.map((d) => ({ day: d.day, value: d[key], on: d.day >= range.from && d.day <= range.to }));
  const sparkNote = trendDays === 'month' ? 'الشهر ده' : trendSpan ? rangeLabel(trendSpan) : 'آخر 7 أيام';
  const violations = topViolations(chats).slice(0, 5);
  const committedValue = chats.filter((c) => c.qc.deal?.status === 'committed').reduce((sum, c) => sum + (PACKAGES[c.qc.packageDiscussed ?? '']?.price ?? 0), 0);
  const atRisk = chats.filter(isAtRisk).length;
  const total = activity.data?.response.total;
  const pending = qc.data?.pending ?? 0;
  const stats = activity.data?.stats;
  const stale = qc.error || activity.error || trend.error;
  const activityState = activity.error && !activity.data ? <LoadError message={activity.error} onRetry={activity.retry} /> : <Loading text="جاري التحميل" className="min-h-64" />;
  const view = list && list !== 'attention' ? listView() : null;

  return (
    <>
      {header}

      {(offline || (stale && activity.data)) && <OfflineNotice />}
      <PendingNotice key={`${shown}${rep}`} pending={pending} query={`days=${period.days}${repParam}`} />

      <div inert={loading} className={`mt-6 grid gap-4 transition-opacity duration-200 md:grid-cols-2 xl:grid-cols-12 ${loading ? 'opacity-60 delay-200' : ''}`}>
        {!chats.length && <Box title="مفيش شاتات متقيّمة في الفترة دي" className="md:col-span-2 xl:col-span-12"><p className="text-muted">واتسي بيقيّم الشات بعد ما الكلام يهدى. تقدر تختار فترة أطول من فوق.</p></Box>}

        {chats.length > 0 && <Reveal className="md:col-span-2 xl:col-span-4"><ScoreCard title="تقييم الفريق" score={score} note={scoreNote} onClick={() => openList('scored')} /></Reveal>}
        <Box title={chart === 'score' ? 'التقييم يوم بيوم' : 'الشاتات حسب التقييم'} note="حسب يوم آخر رسالة في الشات" order={1} className={`md:col-span-2 ${chats.length ? 'xl:col-span-8' : 'xl:col-span-12'}`}
          action={<Segmented label="الرسم بيعرض" value={chart} options={[{ value: 'score', label: 'التقييم' }, { value: 'chats', label: 'الشاتات' }]} onChange={setChart} className="flex bg-subtle" />}>
          {trend.data ? <DayChart days={days} from={range.from} to={range.to} mode={chart} onOpen={(day) => openList(`day:${day}`)} />
            : trend.error ? <LoadError message={trend.error} onRetry={trend.retry} /> : <Loading text="جاري التحميل" className="min-h-72" />}
        </Box>

        {chats.length > 0 && (
          <>
            <Reveal order={2} className="md:col-span-2 xl:col-span-4"><Metric danger label="فيها غلطة خطيرة" value={critical} of={chats.length} points={byDay('critical')} note={sparkNote} onClick={() => openList('critical')} /></Reveal>
            <Reveal order={3} className="xl:col-span-4"><Metric label="سؤال من غير إجابة" value={unanswered} of={chats.length} points={byDay('unanswered')} note={sparkNote} onClick={() => openList('unanswered')} /></Reveal>
            <Reveal order={4} className="xl:col-span-4"><Metric label="من غير خطوة جاية" value={noNext} of={scoredCount} points={byDay('noNext')} note={sparkNote} onClick={() => openList('nonext')} /></Reveal>
          </>
        )}

        <Box title="محتاج تدخلك" className="md:col-span-2 xl:col-span-4"
          action={attention && attention.length > ATTENTION_SHOWN && <MoreButton onClick={() => openList('attention')}>عرض الكل ({num(attention.length)})</MoreButton>}>
          {!attention ? activityState : attention.length ? <AttentionList items={attention.slice(0, ATTENTION_SHOWN)} onOpen={openChat} />
            : <Empty>مفيش إساءة ولا سلوك محتاج مراجعة، ومفيش طالب مستني رد أكتر من ساعة.</Empty>}
        </Box>

        <Box title="سرعة الرد" order={1} className="xl:col-span-4"
          action={total && <Pill tone={total.pendingSalesReplyCount ? 'warning' : 'good'}>{total.pendingSalesReplyCount ? `${count(total.pendingSalesReplyCount, 'طالب', 'طالبين', 'طلاب')} مستنيين` : 'محدش مستني رد'}</Pill>}>
          {!total ? activityState : (
            <SpeedDonut response={total} />
          )}
        </Box>

        <Box title="أكتر المخالفات" order={2} className="xl:col-span-4">
          {violations.length ? (
            <ul className="-mx-2 flex flex-1 flex-col justify-between">
              {violations.map((v) => (
                <li key={v.code}>
                  <button type="button" onClick={() => openList(`code:${v.code}`)} className="block w-full rounded-md px-2 py-2 text-start transition-colors hover:bg-subtle">
                    <span className="mb-2 flex justify-between gap-3"><span>{VIOLATIONS[v.code] ?? 'مخالفة'}</span><span className="shrink-0 text-muted tabular-nums">{chatsCount(v.chats)}</span></span>
                    <Bar share={v.chats / chats.length} />
                  </button>
                </li>
              ))}
            </ul>
          ) : <Empty>مفيش مخالفات في الفترة دي.</Empty>}
        </Box>

        <Box title="الصفقات" className="md:col-span-2 xl:col-span-12" action={atRisk > 0 && <MoreButton onClick={() => openDeals({ list: 'risk' })}>{num(atRisk)} من غير خطوة جاية</MoreButton>}>
          <p className="mb-5 flex flex-wrap items-baseline gap-x-2"><span className="text-2xl font-medium"><Num value={committedValue} /></span><span className="text-base font-medium">جنيه</span><span className="text-muted">قيمة الصفقات شبه المقفولة</span></p>
          <DealFlow chats={chats} onPick={(key) => openDeals({ show: key })} />
        </Box>

        <Box title="السيلز" note="الأقل تقييم الأول" className="md:col-span-2 xl:col-span-12"
          action={stats && (
            <dl className="flex flex-wrap gap-x-6 gap-y-1">
              {([[stats.chats, 'شات'], [stats.total_messages, 'رسالة'], [stats.sales_messages, 'من السيلز'], [stats.customer_messages, 'من الطلاب'], [stats.leadCount, 'طالب جديد'], [stats.followupCount, 'متابعة']] as const).map(([n, label]) => (
                <div key={label} className="flex items-baseline gap-1.5"><dd className="text-base font-medium tabular-nums">{num(n)}</dd><dt className="text-muted">{label}</dt></div>
              ))}
            </dl>
          )}>
          {reps.length ? (
            <table className="-mx-3 w-[calc(100%+1.5rem)]">
              <thead className="text-xs text-muted">
                <tr className="[&>th]:px-3 [&>th]:pb-2 [&>th]:text-start [&>th]:align-bottom [&>th]:font-normal">
                  <th>الاسم</th><th>التقييم</th><th className="hidden sm:table-cell">الشاتات</th><th className="hidden sm:table-cell">غلطات خطيرة</th><th className="hidden xl:table-cell">أسئلة من غير إجابة</th><th className="hidden xl:table-cell">من غير خطوة جاية</th><th className="hidden lg:table-cell">بيرد في</th><th className="hidden sm:table-cell">مستني رد</th><th className="hidden 2xl:table-cell">أكتر مخالفة</th>
                </tr>
              </thead>
              <tbody>
                {reps.map((r) => {
                  const speed = activity.data?.response.perAccount[r.id];
                  return (
                    <motion.tr key={r.id} layout="position" transition={GLIDE} onClick={() => openList(`rep:${r.id}`)} className="cursor-pointer transition-colors hover:bg-subtle [&>td]:px-3 [&>td]:py-3 [&>td]:tabular-nums [&>td:first-child]:rounded-s-md [&>td:last-child]:rounded-e-md">
                      <td><button type="button" onClick={(e) => { e.stopPropagation(); openList(`rep:${r.id}`); }} className="flex items-center gap-3 rounded-sm text-start font-medium pointer-coarse:min-h-11"><Avatar name={r.name} />{r.name}</button></td>
                      <td>
                        <span className="flex flex-wrap items-center gap-x-3 gap-y-1"><span className="w-6 font-medium">{r.score ?? '—'}</span><Bar share={(r.score ?? 0) / 100} className="hidden h-1.5 w-32 md:block" /><Pill tone={band(r.score).tone}>{band(r.score).label}</Pill></span>
                      </td>
                      <td className="hidden sm:table-cell">{num(r.chats.length)}</td>
                      <td className={`hidden sm:table-cell ${r.critical ? 'font-medium text-danger' : ''}`}>{num(r.critical)}</td>
                      <td className="hidden xl:table-cell">{num(r.chats.filter(hasUnanswered).length)}</td>
                      <td className="hidden xl:table-cell">{num(r.chats.filter(noNextStep).length)}</td>
                      <td className="hidden lg:table-cell">{duration(typicalReply(speed))}</td>
                      <td className="hidden sm:table-cell">{speed ? num(speed.pendingSalesReplyCount) : '—'}</td>
                      <td className="hidden 2xl:table-cell">{r.top ? VIOLATIONS[r.top.code] ?? 'مخالفة' : 'مفيش'}</td>
                    </motion.tr>
                  );
                })}
              </tbody>
            </table>
          ) : <Empty>مفيش شاتات متقيّمة لأي سيلز في الفترة دي.</Empty>}
        </Box>
      </div>

      <AnimatePresence>{(list || chat) && (
        <Drawer key="drawer" title={chat ? 'تفاصيل الشات' : view?.title ?? 'محتاج تدخلك'} onClose={closeDrawer} onBack={chat && list ? () => update({ chat: null, chatRep: null }) : undefined}>
          {chat ? <ChatDetail chatId={chat} accountId={chatRep} version={version} />
            : view ? (list?.startsWith('day:') && !trend.data ? <div className="flex h-full px-5"><Loading text="جاري التحميل" /></div> : <ChatList chats={view.chats} onOpen={openChat} />)
            : <div className="px-6">{attention ? <AttentionList items={attention} onOpen={openChat} /> : activityState}</div>}
        </Drawer>
      )}</AnimatePresence>
    </>
  );
}

import { AnimatePresence, motion } from 'motion/react';
import { useMemo, useState } from 'react';
import { Box, Empty, LoadError, MoreButton, Pill, Skeleton } from '../components/Box';
import { Button } from '../components/Button';
import { ChatDetail } from '../components/ChatDetail';
import { DealBar, DealFlow, dealCounts } from '../components/DealFlow';
import { Drawer } from '../components/Drawer';
import { Filters } from '../components/Filters';
import { ScoreRing } from '../components/Meters';
import { EASE, GLIDE, Num, Reveal, Segmented, useSeen } from '../components/Motion';
import { OfflineNotice, PendingNotice } from '../components/Notices';
import { Arrow } from '../components/ScoreCard';
import { periodRange, rangeLabel, useFilters } from '../lib/filters';
import { count, latin, num, stamp, when } from '../lib/format';
import { DEALS, PACKAGES, humanize } from '../lib/labels';
import { groupReps, isAtRisk, type Chat } from '../lib/qc';
import { useApi } from '../lib/useApi';
import { useHeld } from '../lib/useHeld';
import { useLive } from '../lib/useLive';

const PAGE = 12;
const dealsCount = (n: number) => (n === 1 ? 'صفقة واحدة' : count(n, 'صفقة', 'صفقتين', 'صفقات'));
const price = (c: Chat) => PACKAGES[c.qc.packageDiscussed ?? '']?.price ?? 0;
const worth = (chats: Chat[]) => chats.reduce((sum, c) => sum + price(c), 0);
const inState = (chats: Chat[], ...keys: string[]) => chats.filter((c) => keys.includes(c.qc.deal?.status ?? ''));

/** الكارت الأسود: الفلوس القريبة، وجاية من أنهي باقات. */
function ValueCard({ deals, onOpen }: { deals: Chat[]; onOpen: () => void }) {
  const seen = useSeen();
  const won = inState(deals, 'committed');
  const open = inState(deals, 'waiting_family', 'negotiating');
  const unknown = won.filter((c) => !price(c)).length;
  return (
    <button type="button" disabled={!won.length} onClick={onOpen} className="group flex h-full w-full flex-col rounded-lg bg-action p-5 text-start text-on-action shadow-card transition-colors enabled:hover:bg-action-strong sm:p-6">
      <span className="flex w-full items-center justify-between text-base font-medium">شبه مقفولة{won.length > 0 && <Arrow />}</span>
      <span className="mt-6 flex flex-wrap items-baseline gap-x-2"><span className="text-3xl font-medium"><Num value={worth(won)} /></span><span className="text-base font-medium">جنيه</span></span>
      <span className="text-on-action-muted">{won.length ? `من ${dealsCount(won.length)}${unknown ? `، منهم ${num(unknown)} لسه من غير باقة` : ''}` : 'محدش قال إنه هيدفع في الفترة دي'}</span>
      <span className="my-auto block w-full space-y-4 py-8">
        {Object.entries(PACKAGES).map(([key, p], i) => {
          const own = won.filter((c) => c.qc.packageDiscussed === key).length;
          return (
            <span key={key} className="block">
              <span className="mb-1.5 flex justify-between gap-3"><span>{p.name} <span className="text-on-action-muted">{num(p.price)} جنيه</span></span><span className="tabular-nums">{num(own)}</span></span>
              <span aria-hidden="true" className="block h-1.5 overflow-hidden rounded-full bg-on-action/15"><motion.span className="block h-full rounded-full bg-on-action" initial={{ width: '0%' }} animate={{ width: `${seen && won.length ? (own / won.length) * 100 : 0}%` }} transition={{ duration: 0.9, ease: EASE, delay: i * 0.08 }} /></span>
            </span>
          );
        })}
      </span>
      <span className="text-on-action-muted">وفيه <span className="font-medium text-on-action">{num(worth(open))} جنيه</span> مع طلاب بيتفاوضوا أو مستنيين الأهل</span>
    </button>
  );
}

function DealCard({ chat, onOpen }: { chat: Chat; onOpen: () => void }) {
  const { deal, nextStep, packageDiscussed, priceCorrect } = chat.qc;
  const pack = PACKAGES[packageDiscussed ?? ''];
  const alive = ['committed', 'waiting_family', 'negotiating'].includes(deal!.status);
  return (
    <button type="button" onClick={onOpen} className="group flex h-full w-full flex-col rounded-lg bg-surface p-5 text-start shadow-card transition-shadow hover:shadow-pop">
      <span className="flex w-full items-center gap-3">
        <ScoreRing score={deal!.probability ?? null} label="احتمال القفل بالمية" />
        <span className="min-w-0 flex-1">
          <bdi className="block truncate text-base font-medium">{chat.customer || chat.customerPhone || 'رقم غير معروف'}</bdi>
          <span className="block truncate text-xs text-muted">مع {chat.accountName}، {when(chat.lastAt)}</span>
        </span>
        <Pill tone={deal!.status === 'committed' ? 'good' : 'neutral'}>{DEALS.find((d) => d.key === deal!.status)?.title}</Pill>
      </span>
      <span className="mt-4 block w-full flex-1">
        {deal!.evidence ? <><span className="block text-xs text-muted">{deal!.evidenceSource === 'voice' ? 'قال في فويس' : 'كتب'}{deal!.evidenceTime && `، ${stamp(deal!.evidenceTime)}`}</span><span className="line-clamp-3">«{deal!.evidence}»</span></>
          : <span className="line-clamp-3 text-muted">{humanize(deal!.reason) || 'مفيش كلام صريح من الطالب.'}</span>}
      </span>
      <span className="mt-4 grid w-full grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <span className="text-muted">الباقة</span><span>{pack ? `${pack.name}، ${num(pack.price)} جنيه` : 'لسه مفيش باقة'}{priceCorrect === false && <span className="font-medium text-danger">، السعر اتقال غلط</span>}</span>
        {deal!.blocker && <><span className="text-muted">المانع</span><span className="line-clamp-2">{humanize(deal!.blocker)}</span></>}
        <span className="text-muted">الخطوة الجاية</span>
        {nextStep?.defined ? <span className="line-clamp-2">{nextStep.description || 'متفق عليها'}{nextStep.due && ` (${latin(nextStep.due)})`}</span> : <span className={alive ? 'text-warning' : 'text-muted'}>مفيش خطوة متفق عليها</span>}
      </span>
    </button>
  );
}

function DealGrid({ deals, onOpen }: { deals: Chat[]; onOpen: (chat: Chat) => void }) {
  const [limit, setLimit] = useState(PAGE);
  return (
    <>
      <ul className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2 2xl:grid-cols-3">
        <AnimatePresence mode="popLayout" initial={false}>
          {deals.slice(0, limit).map((c) => (
            <motion.li key={`${c.chatId}-${c.accountId}`} layout="position" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: { duration: 0.12 } }} transition={{ ...GLIDE, opacity: { duration: 0.25 } }}>
              <DealCard chat={c} onOpen={() => onOpen(c)} />
            </motion.li>
          ))}
        </AnimatePresence>
      </ul>
      {deals.length > limit && <Button variant="ghost" className="mt-4 w-full text-muted" onClick={() => setLimit(limit + PAGE)}>عرض {num(Math.min(PAGE, deals.length - limit))} كمان</Button>}
    </>
  );
}

function ByRep({ deals, active, onPick }: { deals: Chat[]; active: string | null; onPick: (id: string) => void }) {
  const reps = groupReps(deals).map((r) => ({ ...r, won: worth(inState(r.chats, 'committed')) })).sort((a, b) => b.won - a.won || b.chats.length - a.chats.length);
  const most = Math.max(...reps.map((r) => r.chats.length));
  return (
    <ul className="-mx-2">
      {reps.map((r) => (
        <li key={r.id}>
          <button type="button" onClick={() => onPick(r.id)} className="grid w-full grid-cols-[1fr_auto] items-center gap-x-4 gap-y-2 rounded-md px-2 py-3 text-start transition-colors hover:bg-subtle md:grid-cols-[9rem_1fr_9rem]">
            <span className="truncate font-medium">{r.name}</span>
            <span className="order-last col-span-2 flex items-center gap-3 md:order-none md:col-span-1">
              <span className="block min-w-0" style={{ width: `${(r.chats.length / most) * 100}%` }}><DealBar counts={dealCounts(r.chats)} active={active} className="h-5 rounded-sm" /></span>
              <span className="shrink-0 text-xs text-muted tabular-nums">{num(r.chats.length)}</span>
            </span>
            <span className="text-end tabular-nums">{r.won ? `${num(r.won)} جنيه` : <span className="text-muted">مفيش شبه مقفول</span>}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function Deals() {
  const { period, rep, show, list, chat, chatRep, update } = useFilters();
  const { version, offline } = useLive();
  const query = `days=${period.days}${rep ? `&accountId=${encodeURIComponent(rep)}` : ''}`;
  const now = useApi<{ chats: Chat[]; pending: number }>(`/qc-chats?refresh=0&${query}`, version);
  const accounts = useApi<{ accounts: { id: string; name: string }[] }>('/accounts');
  const { data, error } = useHeld({ data: now.data, error: now.error }, !now.loading);

  const status = DEALS.some((d) => d.key === show) ? show : null;
  const risk = list === 'risk';
  const chats = data?.chats;
  // «none» معناها لسه مفيش كلام عن دفع، فمش صفقة.
  const deals = useMemo(() => (chats ?? []).filter((c) => DEALS.some((d) => d.key === c.qc.deal?.status))
    .sort((a, b) => (b.qc.deal!.probability ?? 0) - (a.qc.deal!.probability ?? 0) || Date.parse(b.lastAt) - Date.parse(a.lastAt)), [chats]);
  const picked = status ? inState(deals, status) : deals;
  const atRisk = picked.filter(isAtRisk);
  const shown = risk ? atRisk : picked;
  const early = (chats?.length ?? 0) - deals.length;
  const title = DEALS.find((d) => d.key === status)?.title ?? 'كل الصفقات';
  const pickStatus = (key: string) => update({ show: key === status ? null : key, list: null });

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-medium">الصفقات</h1>
          <p className="text-muted">{rangeLabel(periodRange(period.key))}</p>
        </div>
        <Filters period={period.key} rep={rep} reps={accounts.data?.accounts ?? []} onChange={(c) => update({ ...c, chat: null, chatRep: null })} />
      </header>
      {(offline || (error && chats)) && <OfflineNotice />}
      <PendingNotice key={query} pending={data?.pending ?? 0} query={query} />

      {!chats ? (
        error ? <Box title="الصفقات" className="mt-6"><LoadError message={error} onRetry={now.retry} /></Box> : (
          <div role="status" className="mt-6 grid gap-4 xl:grid-cols-12">
            <span className="sr-only">جاري تحميل الصفقات</span>
            <Skeleton className="h-96 rounded-lg xl:col-span-4" /><Skeleton className="h-96 rounded-lg xl:col-span-8" />
          </div>
        )
      ) : (
        <div inert={now.loading} className={`mt-6 grid grid-cols-[minmax(0,1fr)] gap-4 transition-opacity duration-200 xl:grid-cols-12 ${now.loading ? 'opacity-60 delay-200' : ''}`}>
          {!deals.length ? (
            <Box title="مفيش صفقات" className="xl:col-span-12"><Empty>{chats.length ? 'لسه مفيش طالب وصل لكلام عن الدفع أو القرار في الفترة دي. اختار فترة أطول.' : 'مفيش شاتات متقيّمة في الفترة دي. اختار فترة أطول.'}</Empty></Box>
          ) : (
            <>
              <Reveal className="xl:col-span-4"><ValueCard deals={deals} onOpen={() => update({ show: 'committed', list: null })} /></Reveal>
              <Box title="واقفين فين" note={`${dealsCount(deals.length)}${early ? `، غير ${num(early)} شات لسه مفيهمش كلام عن الدفع` : ''}`} order={1} className="xl:col-span-8">
                <DealFlow chats={deals} selected={status} hints onPick={pickStatus} />
              </Box>

              <section aria-label={title} className="mt-4 min-w-0 xl:col-span-12">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex min-h-9 items-center gap-2">
                    <div><h2 className="text-lg font-medium">{title}</h2><p className="text-xs text-muted">الأقرب للقفل الأول</p></div>
                    {status && <MoreButton onClick={() => update({ show: null })}>عرض الكل</MoreButton>}
                  </div>
                  <Segmented label="الخطوة الجاية" value={risk ? 'risk' : 'all'} onChange={(v) => update({ list: v === 'risk' ? 'risk' : null })} className="flex bg-surface shadow-card"
                    options={[{ value: 'all', label: 'الكل', extra: <span className="ms-2 opacity-70">{num(picked.length)}</span> }, { value: 'risk', label: 'مهتم من غير خطوة جاية', extra: <span className="ms-2 opacity-70">{num(atRisk.length)}</span> }]} />
                </div>
                {shown.length ? <DealGrid key={query} deals={shown} onOpen={(c) => update({ chat: c.chatId, chatRep: c.accountId })} />
                  : <div className="flex rounded-lg bg-surface p-5 shadow-card"><Empty>{risk ? 'كل طالب مهتم هنا معاه خطوة جاية متفق عليها.' : 'مفيش صفقات بالحالة دي في الفترة دي.'}</Empty></div>}
              </section>

              {!rep && new Set(deals.map((c) => c.accountId)).size > 1 && (
                <Box title="صفقات كل سيلز" note="الأعلى قيمة شبه مقفولة الأول" className="xl:col-span-12"><ByRep deals={deals} active={status} onPick={(id) => { update({ rep: id }); window.scrollTo(0, 0); }} /></Box>
              )}
            </>
          )}
        </div>
      )}

      <AnimatePresence>
        {chat && <Drawer key="deal" title="الصفقة" onClose={() => update({ chat: null, chatRep: null })}><ChatDetail chatId={chat} accountId={chatRep} version={version} /></Drawer>}
      </AnimatePresence>
    </>
  );
}

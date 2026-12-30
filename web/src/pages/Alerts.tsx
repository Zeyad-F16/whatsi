import { Mic } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useMemo, useState, type ReactNode } from 'react';
import { Bars } from '../components/Bars';
import { Avatar, Box, Empty, LoadError, MoreButton, Pill, Skeleton } from '../components/Box';
import { Button } from '../components/Button';
import { ChatDetail } from '../components/ChatDetail';
import { Drawer } from '../components/Drawer';
import { Filters } from '../components/Filters';
import { InstantAlerts } from '../components/InstantAlerts';
import { EASE, GLIDE, Num, Reveal, Segmented, useSeen } from '../components/Motion';
import { OfflineNotice, PendingNotice } from '../components/Notices';
import { SearchBox } from '../components/SearchBox';
import { VoicePlayer } from '../components/VoicePlayer';
import { useFeedback } from '../components/Feedback';
import { api, ApiError } from '../lib/api';
import { ALERT_TYPES, SEVERITIES, alertTitle, buildAlerts, type Alert } from '../lib/alerts';
import { periodRange, rangeLabel, useFilters } from '../lib/filters';
import { count, length, norm, num, when } from '../lib/format';
import { humanize } from '../lib/labels';
import type { Activity, Chat, Voice } from '../lib/qc';
import { useManagerAlerts } from '../lib/managerAlerts';
import { useApi } from '../lib/useApi';
import { useHeld } from '../lib/useHeld';
import { useLive } from '../lib/useLive';

const PAGE = 20;
type Open = (chatId: string, accountId: string, msg: string) => void;
const extra = (n: number) => <span className="ms-2 opacity-70">{num(n)}</span>;
const alertsCount = (n: number) => count(n, 'تنبيه', 'تنبيهين', 'تنبيهات');

/** الكارت الأسود: كام حاجة محتاجة مراجعة، وقد إيه منها خطير. */
function TotalCard({ alerts, active, onPick }: { alerts: Alert[]; active: string | null; onPick: (key: string) => void }) {
  const seen = useSeen();
  const fromSales = alerts.filter((a) => a.fromSales).length;
  return (
    <section className="flex h-full flex-col rounded-lg bg-action p-5 text-on-action shadow-card sm:p-6">
      <h2 className="text-base font-medium">محتاج مراجعتك</h2>
      <p className="mt-6 text-3xl font-medium"><Num value={alerts.length} /></p>
      <p className="text-on-action-muted">{!fromSales ? 'كلهم من الطلاب' : fromSales === alerts.length ? 'كلهم من السيلز' : `${num(fromSales)} من السيلز، و${num(alerts.length - fromSales)} من الطلاب`}</p>
      <ul className="-mx-3 mt-auto space-y-1 pt-6">
        {SEVERITIES.map((s, i) => {
          const own = alerts.filter((a) => a.severity === s.key).length;
          return (
            <li key={s.key}>
              <button type="button" disabled={!own && active !== s.key} aria-pressed={active === s.key} onClick={() => onPick(s.key)} className={`block w-full rounded-md px-3 py-2 text-start transition-colors ${active === s.key ? 'bg-action-strong' : 'enabled:hover:bg-action-strong'}`}>
                <span className="mb-1.5 flex justify-between gap-3"><span>{s.label}</span><span className="tabular-nums">{num(own)}</span></span>
                <span aria-hidden="true" className="block h-1.5 overflow-hidden rounded-full bg-on-action/15"><motion.span className={`block h-full rounded-full ${s.key === 'high' ? 'bg-mark-bad' : 'bg-on-action'}`} initial={{ width: '0%' }} animate={{ width: `${seen && alerts.length ? (own / alerts.length) * 100 : 0}%` }} transition={{ duration: 0.9, ease: EASE, delay: i * 0.08 }} /></span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function AlertCard({ alert: a, onOpen }: { alert: Alert; onOpen: () => void }) {
  const level = SEVERITIES.find((s) => s.key === a.severity)!;
  return (
    <button type="button" onClick={onOpen} className="flex h-full w-full flex-col rounded-lg bg-surface p-5 text-start shadow-card transition-shadow hover:shadow-pop">
      <span className="flex w-full items-center justify-between gap-3"><span className="text-base font-medium">{alertTitle(a.type)}</span><Pill tone={level.tone}>{level.label}</Pill></span>
      <span className="mt-3 block w-full flex-1">
        <span className="block text-xs text-muted">{a.fromSales ? 'السيلز' : 'الطالب'} {a.voice ? 'قال في فويس' : 'قال'}</span>
        <span dir="auto" className="line-clamp-4 break-words">«{a.quote}»</span>
        {a.why && <span className="mt-1.5 block text-muted">{humanize(a.why)}</span>}
      </span>
      <span className="mt-4 block w-full truncate text-xs text-muted">{a.rep} مع <bdi>{a.student || 'رقم غير معروف'}</bdi>{a.time && `، ${a.time}`}</span>
    </button>
  );
}

function AlertsView({ alerts, rep, show, sort, update, onOpen }: { alerts: Alert[]; rep: string; show: string | null; sort: string | null; update: (c: Record<string, string | null>) => void; onOpen: Open }) {
  const [limit, setLimit] = useState(PAGE);
  const type = ALERT_TYPES.some((t) => t.key === show) ? show : null;
  const level = SEVERITIES.some((s) => s.key === sort) ? sort : null;
  if (!alerts.length) return <Box title="مفيش حاجة محتاجة مراجعة"><p className="text-muted">مفيش كلام مسيء ولا سلوك غريب في الفترة دي. اختار فترة أطول لو عايز تراجع القديم.</p></Box>;

  const types = ALERT_TYPES.map((t) => ({ ...t, value: alerts.filter((a) => a.type === t.key).length })).filter((t) => t.value || t.key === type).sort((a, b) => b.value - a.value);
  const reps = [...new Map(alerts.map((a) => [a.accountId, a.rep]))].map(([key, title]) => ({ key, title, value: alerts.filter((a) => a.accountId === key).length })).sort((a, b) => b.value - a.value);
  const shown = alerts.filter((a) => (!type || a.type === type) && (!level || a.severity === level));
  const title = [type ? alertTitle(type) : 'كل التنبيهات', level && SEVERITIES.find((s) => s.key === level)!.label].filter(Boolean).join('، ');
  return (
    <>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Reveal className="md:max-xl:col-span-2"><TotalCard alerts={alerts} active={level} onPick={(key) => update({ sort: key === level ? null : key })} /></Reveal>
        <Box title="إيه اللي بيتكرر" order={1} className={rep || reps.length < 2 ? 'md:max-xl:col-span-2 xl:col-span-2' : ''}><Bars rows={types} active={type} onPick={(key) => update({ show: key === type ? null : key })} /></Box>
        {!rep && reps.length > 1 && <Box title="عند مين" note="منه أو من طلابه" order={2}><Bars rows={reps} onPick={(key) => update({ rep: key })} /></Box>}
      </div>
      <section aria-label={title} className="mt-8">
        <div className="mb-4 flex min-h-9 items-center gap-2">
          <div><h2 className="text-lg font-medium">{title}</h2><p className="text-xs text-muted">{alertsCount(shown.length)}، الأخطر الأول. راجع الشات قبل ما تاخد قرار.</p></div>
          {(type || level) && <MoreButton onClick={() => update({ show: null, sort: null })}>عرض الكل</MoreButton>}
        </div>
        {shown.length ? (
          <ul className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2 2xl:grid-cols-3">
            <AnimatePresence mode="popLayout" initial={false}>
              {shown.slice(0, limit).map((a) => (
                <motion.li key={a.key} layout="position" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: { duration: 0.12 } }} transition={{ ...GLIDE, opacity: { duration: 0.25 } }}>
                  <AlertCard alert={a} onOpen={() => onOpen(a.chatId, a.accountId, a.msg)} />
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
        ) : <div className="flex rounded-lg bg-surface p-5 shadow-card"><Empty>مفيش تنبيه بالاختيار ده. غيّر الدرجة أو النوع.</Empty></div>}
        {shown.length > limit && <Button variant="ghost" className="mt-4 w-full text-muted" onClick={() => setLimit(limit + PAGE)}>عرض {num(Math.min(PAGE, shown.length - limit))} كمان</Button>}
      </section>
    </>
  );
}

const VOICE_FILTERS = [
  { key: 'all', label: 'الكل', test: () => true }, { key: 'sales', label: 'من السيلز', test: (v: Voice) => v.sender === 'sales' },
  { key: 'customer', label: 'من الطلاب', test: (v: Voice) => v.sender !== 'sales' }, { key: 'abusive', label: 'فيها كلام مسيء', test: (v: Voice) => v.abusive },
  { key: 'raw', label: 'من غير تفريغ', test: (v: Voice) => !v.transcript },
];

function VoicesView({ voices, show, onShow, onOpen }: { voices: Voice[]; show: string | null; onShow: (key: string | null) => void; onOpen: Open }) {
  const [limit, setLimit] = useState(PAGE);
  const [text, setText] = useState('');
  const { toast } = useFeedback();
  const [retried, setRetried] = useState<Set<string>>(new Set());
  const [sending, setSending] = useState<string | null>(null);
  async function transcribe(id: string) {
    setSending(id);
    try {
      const { count: queued } = await api<{ count: number }>('/audio/retry', { method: 'POST', body: { audioIds: [id] } });
      if (queued) setRetried((prev) => new Set(prev).add(id));
      toast(queued ? 'واتسي هيفرّغ الفويس تاني خلال دقايق.' : 'الفويس ده مش محتاج إعادة تفريغ.');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'الطلب متبعتش. جرّب تاني.', true);
    } finally {
      setSending(null);
    }
  }
  const filter = VOICE_FILTERS.find((f) => f.key === show) ?? VOICE_FILTERS[0];
  const wanted = norm(text.trim());
  const shown = useMemo(() => voices.filter(filter.test).filter((v) => !wanted || norm(`${v.customerName} ${v.accountName} ${v.transcript} ${v.tone} ${v.customerPhone}`).includes(wanted))
    .sort((a, b) => Number(b.abusive) - Number(a.abusive) || Date.parse(b.timestamp) - Date.parse(a.timestamp)), [voices, filter, wanted]);
  if (!voices.length) return <Box title="مفيش فويسات"><p className="text-muted">محدش بعت فويس في الفترة دي. اختار فترة أطول.</p></Box>;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="-mx-4 max-w-[calc(100%+2rem)] overflow-x-auto px-4 py-1 [scrollbar-width:none]">
          <Segmented label="الفويسات المعروضة" value={filter.key} onChange={(key) => { setLimit(PAGE); onShow(key === 'all' ? null : key); }} className="flex w-fit bg-surface shadow-card" options={VOICE_FILTERS.map((f) => ({ value: f.key, label: f.label, extra: extra(voices.filter(f.test).length) }))} />
        </div>
        <SearchBox label="بحث في الفويسات" placeholder="كلمة اتقالت أو اسم" value={text} onChange={(v) => { setLimit(PAGE); setText(v); }} />
      </div>
      <Box title={filter.key === 'all' ? 'كل الفويسات' : `فويسات ${filter.label}`} note={`${count(shown.length, 'فويس', 'فويسين', 'فويسات')}، ${voices.some((v) => v.abusive) ? 'المسيء الأول وبعده الأحدث' : 'الأحدث الأول'}`} className="mt-4">
        {shown.length ? (
          <ul className="-mx-3">
            {shown.slice(0, limit).map((v, i) => (
              <motion.li key={v.id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, ease: EASE, delay: (i % PAGE) * 0.02 }}>
                <button type="button" onClick={() => onOpen(v.chatId, v.accountId, `audio-${v.id}`)} className="flex w-full gap-3 rounded-md px-3 py-3.5 text-start transition-colors hover:bg-subtle">
                  <Avatar name={v.sender === 'sales' ? v.accountName : v.customerName} className="mt-0.5 size-10" />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="font-medium"><bdi>{(v.sender === 'sales' ? v.accountName : v.customerName || v.customerPhone) || 'رقم غير معروف'}</bdi></span>
                      <span className="text-muted">لـ <bdi>{(v.sender === 'sales' ? v.customerName || v.customerPhone : v.accountName) || 'رقم غير معروف'}</bdi></span>
                      {v.abusive && <Pill tone="danger">كلام مسيء</Pill>}
                    </span>
                    <span dir="auto" className={`mt-1 line-clamp-3 break-words ${v.transcript ? '' : 'text-muted'}`}>{v.transcript ? `«${v.transcript}»` : v.failed ? retried.has(v.id) ? 'واتسي هيفرّغه تاني خلال دقايق.' : 'واتسي معرفش يفرّغ الفويس ده.' : 'الفويس لسه بيتفرّغ.'}</span>
                    <span className="mt-1 flex flex-wrap items-center gap-x-3 text-xs text-muted">
                      <span className="flex items-center gap-1"><Mic size={14} aria-hidden="true" />{v.durationSec ? <span className="tabular-nums"><span className="sr-only">المدة </span>{length(v.durationSec)}</span> : 'المدة مش معروفة'}</span>
                      {v.tone && <span>النبرة: {v.tone}</span>}
                      <span>{when(v.timestamp)}</span>
                    </span>
                  </span>
                </button>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 ps-16 pe-3 pb-3">
                  <VoicePlayer id={v.id} seconds={v.durationSec} />
                  {v.failed && !retried.has(v.id) && <Button variant="secondary" disabled={sending === v.id} onClick={() => transcribe(v.id)}>إعادة التفريغ</Button>}
                </div>
              </motion.li>
            ))}
          </ul>
        ) : <Empty>{wanted ? 'مفيش فويس بالبحث ده. جرّب كلمة تانية.' : filter.key === 'abusive' ? 'مفيش فويس فيه كلام مسيء في الفترة دي.' : filter.key === 'raw' ? 'كل الفويسات متفرّغة.' : 'مفيش فويسات هنا في الفترة دي.'}</Empty>}
        {shown.length > limit && <Button variant="ghost" className="mt-2 w-full text-muted" onClick={() => setLimit(limit + PAGE)}>عرض {num(Math.min(PAGE, shown.length - limit))} كمان</Button>}
      </Box>
    </>
  );
}

export function Alerts() {
  const { period, rep, show, sort, list, chat, chatRep, msg, update } = useFilters();
  const { version, offline } = useLive();
  const account = rep ? `&accountId=${encodeURIComponent(rep)}` : '';
  const query = `days=${period.days}${account}`;
  const qcNow = useApi<{ chats: Chat[]; pending: number }>(`/qc-chats?refresh=0&${query}`, version);
  const activityNow = useApi<Activity>(`/activity?period=${period.key}${account}`, version);
  const voicesNow = useApi<{ voices: Voice[] }>(`/voices?period=${period.key}${account}`, version);
  const accounts = useApi<{ accounts: { id: string; name: string }[] }>('/accounts');
  const loading = qcNow.loading || activityNow.loading || voicesNow.loading;
  const { qc, activity, voices, error } = useHeld({ qc: qcNow.data, activity: activityNow.data, voices: voicesNow.data?.voices ?? null, error: qcNow.error || activityNow.error || voicesNow.error }, !loading);

  const alerts = useMemo(() => (qc && activity ? buildAlerts(qc.chats, activity.abuse) : null), [qc, activity]);
  const onVoices = list === 'voices';
  const onNow = list === 'now';
  const { unseen } = useManagerAlerts();
  const ready = onVoices ? voices : alerts;
  const retry = () => { qcNow.retry(); activityNow.retry(); voicesNow.retry(); };
  const onOpen: Open = (chatId, accountId, m) => update({ chat: chatId, chatRep: accountId, msg: m });

  let body: ReactNode;
  if (onNow) {
    body = <InstantAlerts rep={rep} show={show} onShow={(key) => update({ show: key })} onOpen={(a) => update({ chat: a.chat_id, chatRep: a.account_id, msg: null })} />;
  } else if (!ready) {
    body = error ? <Box title={onVoices ? 'الفويسات' : 'التنبيهات'}><LoadError message={error} onRetry={retry} /></Box> : (
      <div role="status" className="grid gap-4 xl:grid-cols-3"><span className="sr-only">جاري تحميل التنبيهات</span>{[0, 1, 2].map((i) => <Skeleton key={i} className="h-80 rounded-lg" />)}</div>
    );
  } else {
    body = onVoices ? <VoicesView key={`v-${period.key}-${rep}`} voices={voices!} show={show} onShow={(key) => update({ show: key })} onOpen={onOpen} />
      : <AlertsView key={`a-${period.key}-${rep}`} alerts={alerts!} rep={rep} show={show} sort={sort} update={update} onOpen={onOpen} />;
  }

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-medium">التنبيهات</h1>
          <p className="text-muted">{onNow ? 'آخر 100 تنبيه، من كل الأيام' : rangeLabel(periodRange(period.key))}</p>
        </div>
        <Filters noPeriod={onNow} period={period.key} rep={rep} reps={accounts.data?.accounts ?? []} onChange={(c) => update({ ...c, chat: null, chatRep: null, msg: null })} />
      </header>
      {(offline || (error && ready && !onNow)) && <OfflineNotice />}
      {!onNow && <PendingNotice key={query} pending={qc?.pending ?? 0} query={query} />}
      <Segmented label="المعروض" value={onVoices ? 'voices' : onNow ? 'now' : 'alerts'} onChange={(v) => update({ list: v === 'alerts' ? null : v, show: null, sort: null })} className="mt-4 flex w-fit bg-surface shadow-card"
        options={[{ value: 'now', label: 'فورية', extra: unseen > 0 && extra(unseen) }, { value: 'alerts', label: 'محتاج مراجعة', extra: alerts && extra(alerts.length) }, { value: 'voices', label: 'الفويسات', extra: voices && extra(voices.length) }]} />
      <div inert={loading && !onNow} className={`mt-4 transition-opacity duration-200 ${loading && ready && !onNow ? 'opacity-60 delay-200' : ''}`}>{body}</div>

      <AnimatePresence>
        {chat && <Drawer key="chat" title="الشات" onClose={() => update({ chat: null, chatRep: null, msg: null })}><ChatDetail chatId={chat} accountId={chatRep} version={version} focus={msg} /></Drawer>}
      </AnimatePresence>
    </>
  );
}

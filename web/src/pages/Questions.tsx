import { AnimatePresence, motion } from 'motion/react';
import { useMemo, useState } from 'react';
import { Bars } from '../components/Bars';
import { Box, Empty, LoadError, MoreButton, Pill, Skeleton } from '../components/Box';
import { Button } from '../components/Button';
import { ChatDetail } from '../components/ChatDetail';
import { Drawer } from '../components/Drawer';
import { Filters } from '../components/Filters';
import { Donut } from '../components/Meters';
import { EASE, GLIDE, Num, Reveal, Segmented, useSeen } from '../components/Motion';
import { OfflineNotice, PendingNotice } from '../components/Notices';
import { SearchBox } from '../components/SearchBox';
import { periodRange, rangeLabel, useFilters } from '../lib/filters';
import { chatsCount, count, norm, num, stamp, when } from '../lib/format';
import { UNANSWERED } from '../lib/labels';
import type { Chat, Question } from '../lib/qc';
import { useApi } from '../lib/useApi';
import { useHeld } from '../lib/useHeld';
import { useLive } from '../lib/useLive';

const PAGE = 15;
const FEW = 3;
type Asked = Question & { key: string; chat: Chat };
type Group = { key: string; question: string; known: boolean; answer: string; asked: Asked[] };

const STATUSES = [
  { key: 'no_reply', stroke: 'var(--color-mark-bad)', dot: 'bg-mark-bad' }, { key: 'wrong', stroke: 'var(--color-mark)', dot: 'bg-mark' },
  { key: 'unable', stroke: 'var(--color-mark-2)', dot: 'bg-mark-2' }, { key: 'vague', stroke: 'var(--color-mark-3)', dot: 'bg-mark-3' },
];
/** الناقص من الـ Playbook على الإدارة تضيفه، والموجود على السيلز يراجعه. */
const SOURCES = [
  { key: 'missing', title: 'مش موجودة في الـ Playbook', hint: 'محتاجة إجابة تتضاف', test: (q: Question) => !q.inPlaybook },
  { key: 'known', title: 'إجابتها في الـ Playbook', hint: 'السيلز محتاج يراجعها', test: (q: Question) => !!q.inPlaybook },
];
const times = (n: number) => count(n, 'مرة', 'مرتين', 'مرات').replace('مرة واحد', 'مرة واحدة');
const questionsCount = (n: number) => count(n, 'سؤال', 'سؤالين', 'أسئلة');
const open = (q: Question) => q.status !== 'answered';

/** نفس السؤال بنفس الكلام بيتجمع مرة واحدة، من غير فرق الهمزات وعلامات الاستفهام. */
function groupQuestions(asked: Asked[]): Group[] {
  const groups = new Map<string, Group>();
  for (const q of asked) {
    const key = norm(q.question).replace(/[^\p{L}\p{N}]+/gu, ' ').trim() || q.key;
    const group = groups.get(key) ?? { key, question: q.question, known: false, answer: '', asked: [] };
    group.asked.push(q);
    group.known ||= !!q.inPlaybook;
    group.answer ||= q.playbookAnswer ?? '';
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => b.asked.length - a.asked.length || Date.parse(b.asked[0].chat.lastAt) - Date.parse(a.asked[0].chat.lastAt));
}

function TotalCard({ all, active, onPick }: { all: Asked[]; active: string | null; onPick: (key: string) => void }) {
  const seen = useSeen();
  const waiting = all.filter(open);
  const answered = all.length - waiting.length;
  return (
    <section className="flex h-full flex-col rounded-lg bg-action p-5 text-on-action shadow-card sm:p-6">
      <h2 className="text-base font-medium">من غير إجابة صح</h2>
      <p className="mt-6 text-3xl font-medium"><Num value={waiting.length} /></p>
      <p className="text-on-action-muted">في {chatsCount(new Set(waiting.map((q) => `${q.chat.accountId}|${q.chat.chatId}`)).size)}{answered > 0 && `، وغيرهم ${num(answered)} السيلز جاوب من بره الـ Playbook`}</p>
      <ul className="-mx-3 mt-auto space-y-1 pt-6">
        {SOURCES.map((s, i) => {
          const own = all.filter(s.test).length;
          return (
            <li key={s.key}>
              <button type="button" disabled={!own && active !== s.key} aria-pressed={active === s.key} onClick={() => onPick(s.key)} className={`block w-full rounded-md px-3 py-2 text-start transition-colors ${active === s.key ? 'bg-action-strong' : 'enabled:hover:bg-action-strong'}`}>
                <span className="flex justify-between gap-3"><span>{s.title}</span><span className="tabular-nums">{num(own)}</span></span>
                <span className="mb-1.5 block text-xs text-on-action-muted">{s.hint}</span>
                <span aria-hidden="true" className="block h-1.5 overflow-hidden rounded-full bg-on-action/15"><motion.span className="block h-full rounded-full bg-on-action" initial={{ width: '0%' }} animate={{ width: `${seen && all.length ? (own / all.length) * 100 : 0}%` }} transition={{ duration: 0.9, ease: EASE, delay: i * 0.08 }} /></span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function QuestionCard({ group, onOpen }: { group: Group; onOpen: (q: Asked) => void }) {
  const [all, setAll] = useState(false);
  const shown = all ? group.asked : group.asked.slice(0, FEW);
  return (
    <article className="rounded-lg bg-surface p-5 shadow-card sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <h3 dir="auto" className="min-w-0 flex-1 basis-60 text-base font-medium break-words">{group.question}</h3>
        <span className="flex shrink-0 items-center gap-3">{group.asked.length > 1 && <span className="text-muted">اتسأل {times(group.asked.length)}</span>}{!group.known && <Pill tone="warning">مش في الـ Playbook</Pill>}</span>
      </div>
      {group.answer && <p className="mt-3 rounded-md bg-success-soft px-3.5 py-2.5 text-success"><span className="block text-xs">الإجابة في الـ Playbook</span>{group.answer}</p>}
      <ul className="-mx-3 mt-3">
        {shown.map((q) => (
          <li key={q.key}>
            <button type="button" onClick={() => onOpen(q)} className="grid w-full gap-x-6 gap-y-1 rounded-md px-3 py-2.5 text-start transition-colors hover:bg-subtle md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
              <span className="min-w-0">
                <span className="block truncate"><bdi className="font-medium">{q.chat.customer || q.chat.customerPhone || 'رقم غير معروف'}</bdi>{q.askedBy === 'parent' && <span className="text-muted"> (ولي أمر)</span>}<span className="text-muted"> مع {q.chat.accountName}</span></span>
                <span className="block text-xs text-muted">{q.time ? `سأل ${stamp(q.time)}، ` : ''}آخر رسالة {when(q.chat.lastAt)}</span>
              </span>
              <span className="min-w-0"><span className={open(q) ? 'text-danger' : 'text-success'}>{UNANSWERED[q.status] ?? 'محتاج إجابة'}</span>{q.salesReply && <span dir="auto" className="line-clamp-2 break-words">السيلز قال: «{q.salesReply}»</span>}</span>
            </button>
          </li>
        ))}
      </ul>
      {group.asked.length > FEW && <Button variant="ghost" className="-mb-2 mt-1 w-full text-muted" onClick={() => setAll(!all)}>{all ? 'عرض أقل' : `عرض ${num(group.asked.length - FEW)} كمان`}</Button>}
    </article>
  );
}

function QuestionList({ groups, onOpen }: { groups: Group[]; onOpen: (q: Asked) => void }) {
  const [limit, setLimit] = useState(PAGE);
  return (
    <>
      <ul className="space-y-4">
        <AnimatePresence mode="popLayout" initial={false}>
          {groups.slice(0, limit).map((g) => (
            <motion.li key={g.key} layout="position" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: { duration: 0.12 } }} transition={{ ...GLIDE, opacity: { duration: 0.25 } }}><QuestionCard group={g} onOpen={onOpen} /></motion.li>
          ))}
        </AnimatePresence>
      </ul>
      {groups.length > limit && <Button variant="ghost" className="mt-4 w-full text-muted" onClick={() => setLimit(limit + PAGE)}>عرض {num(Math.min(PAGE, groups.length - limit))} كمان</Button>}
    </>
  );
}

export function Questions() {
  const { period, rep, show, list, chat, chatRep, msg, update } = useFilters();
  const { version, offline } = useLive();
  const [text, setText] = useState('');
  const query = `days=${period.days}${rep ? `&accountId=${encodeURIComponent(rep)}` : ''}`;
  const now = useApi<{ chats: Chat[]; pending: number }>(`/qc-chats?refresh=0&${query}`, version);
  const accounts = useApi<{ accounts: { id: string; name: string }[] }>('/accounts');
  const { data, error } = useHeld({ data: now.data, error: now.error }, !now.loading);

  const chats = data?.chats;
  const all = useMemo<Asked[]>(() => (chats ?? []).flatMap((c) => (c.qc.unansweredQuestions ?? []).map((q, i) => ({ ...q, key: `${c.accountId}|${c.chatId}|${i}`, chat: c })))
    .sort((a, b) => Date.parse(b.chat.lastAt) - Date.parse(a.chat.lastAt)), [chats]);
  const source = SOURCES.find((s) => s.key === list);
  const inSource = source ? all.filter(source.test) : all;
  const statuses = [...STATUSES.map((s) => s.key), 'answered'].map((key) => ({ key, value: inSource.filter((q) => q.status === key).length }));
  const status = show && UNANSWERED[show] ? show : null;
  const wanted = norm(text.trim());
  const shown = inSource.filter((q) => (!status || q.status === status) && (!wanted || norm(`${q.question} ${q.salesReply ?? ''} ${q.chat.customer} ${q.chat.accountName}`).includes(wanted)));
  const groups = groupQuestions(shown);
  const reps = [...new Map(all.map((q) => [q.chat.accountId, q.chat.accountName]))].map(([key, title]) => ({ key, title, value: all.filter((q) => open(q) && q.chat.accountId === key).length })).filter((r) => r.value).sort((a, b) => b.value - a.value);
  const compare = !rep && reps.length > 1;
  const waiting = all.filter(open);
  const quiet = waiting.filter((q) => q.status === 'no_reply').length;

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-medium">أسئلة من غير إجابة</h1>
          <p className="text-muted">{rangeLabel(periodRange(period.key))}</p>
        </div>
        <Filters period={period.key} rep={rep} reps={accounts.data?.accounts ?? []} onChange={(c) => update({ ...c, chat: null, chatRep: null, msg: null })} />
      </header>
      {(offline || (error && chats)) && <OfflineNotice />}
      <PendingNotice key={query} pending={data?.pending ?? 0} query={query} />

      <div inert={now.loading} className={`mt-6 transition-opacity duration-200 ${now.loading && chats ? 'opacity-60 delay-200' : ''}`}>
        {!chats ? (
          error ? <Box title="الأسئلة"><LoadError message={error} onRetry={now.retry} /></Box>
            : <div role="status" className="grid gap-4 xl:grid-cols-3"><span className="sr-only">جاري تحميل الأسئلة</span>{[0, 1, 2].map((i) => <Skeleton key={i} className="h-96 rounded-lg" />)}</div>
        ) : !all.length ? (
          <Box title="مفيش أسئلة من غير إجابة"><p className="text-muted">{chats.length ? 'كل أسئلة الطلاب اترد عليها في الفترة دي.' : 'مفيش شاتات متقيّمة في الفترة دي. اختار فترة أطول.'}</p></Box>
        ) : (
          <>
            <div className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2 xl:grid-cols-3">
              <Reveal className="md:max-xl:col-span-2"><TotalCard all={all} active={source?.key ?? null} onPick={(key) => update({ list: key === list ? null : key, show: null })} /></Reveal>
              <Box title="إيه اللي حصل" order={1} className={compare ? '' : 'md:max-xl:col-span-2 xl:col-span-2'}>
                {waiting.length ? (
                  <Donut unit="سؤال" slices={STATUSES.map((s) => ({ ...s, label: UNANSWERED[s.key], value: waiting.filter((q) => q.status === s.key).length }))}>
                    <span className="text-lg font-medium">{Math.round((quiet / waiting.length) * 100)}%</span><span className="text-xs text-muted">محدش رد عليهم</span>
                  </Donut>
                ) : <Empty>كل الأسئلة دي السيلز جاوب عليها.</Empty>}
              </Box>
              {compare && <Box title="عند مين" order={2}><Bars rows={reps} onPick={(key) => { update({ rep: key }); window.scrollTo(0, 0); }} /></Box>}
            </div>

            <section aria-label="الأسئلة" className="mt-8">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-h-9 items-center gap-2">
                  <div><h2 className="text-lg font-medium">{source?.title ?? 'كل الأسئلة'}</h2><p className="text-xs text-muted">{questionsCount(groups.length)}، الأكتر تكرار الأول</p></div>
                  {source && <MoreButton onClick={() => update({ list: null, show: null })}>عرض الكل</MoreButton>}
                </div>
                <SearchBox label="بحث في الأسئلة" placeholder="كلمة في السؤال أو اسم" value={text} onChange={setText} />
              </div>
              <div className="-mx-4 mb-4 overflow-x-auto px-4 py-1 [scrollbar-width:none]">
                <Segmented label="اللي حصل" value={status ?? 'all'} onChange={(key) => update({ show: key === 'all' ? null : key })} className="flex w-fit bg-surface shadow-card"
                  options={[{ key: 'all', value: inSource.length }, ...statuses.filter((s) => s.value || s.key === status)].map((s) => ({ value: s.key, label: s.key === 'all' ? 'الكل' : UNANSWERED[s.key], extra: <span className="ms-2 opacity-70">{num(s.value)}</span> }))} />
              </div>
              {groups.length ? <QuestionList key={`${query}|${list}|${status}|${wanted}`} groups={groups} onOpen={(q) => update({ chat: q.chat.chatId, chatRep: q.chat.accountId, msg: `q:${q.question}` })} />
                : <div className="flex rounded-lg bg-surface p-5 shadow-card"><Empty>{wanted ? 'مفيش سؤال بالبحث ده. جرّب كلمة تانية.' : 'مفيش أسئلة بالاختيار ده.'}</Empty></div>}
            </section>
          </>
        )}
      </div>

      <AnimatePresence>
        {chat && <Drawer key="chat" title="الشات" onClose={() => update({ chat: null, chatRep: null, msg: null })}><ChatDetail chatId={chat} accountId={chatRep} version={version} focus={msg} /></Drawer>}
      </AnimatePresence>
    </>
  );
}

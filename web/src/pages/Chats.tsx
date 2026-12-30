import { ArrowDown, ArrowRight, ArrowUpDown, ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { motion } from 'motion/react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Avatar, Empty, LoadError, Skeleton } from '../components/Box';
import { IconButton } from '../components/Button';
import { ChatHead, ChatLoading, Evaluation, Thread, useChat, type FullChat, type Target } from '../components/ChatDetail';
import { ChatRows, sortChats } from '../components/ChatRow';
import { Filters } from '../components/Filters';
import { EASE, Num, Segmented } from '../components/Motion';
import { OfflineNotice, PendingNotice } from '../components/Notices';
import { periodRange, rangeLabel, useFilters } from '../lib/filters';
import { chatsCount, count, latin, norm, stamp } from '../lib/format';
import { CHAT_FILTERS, chatFilter, type Chat } from '../lib/qc';
import { useApi } from '../lib/useApi';
import { useHeld } from '../lib/useHeld';
import { useLive } from '../lib/useLive';
import { useMedia } from '../lib/useMedia';

type Found = { chatId: string; accountId: string; accountName: string; customer: string; customerPhone: string; msgs: number; voices: number; lastAt: string };
type OpenChat = (chat: { chatId: string; accountId: string }) => void;

/** السيرفر بيرفض البحث القصير، فبنقول للمستخدم ناقص إيه بدل ما نبعت ونستنى الرفض. */
function searchHint(q: string) {
  if (q.includes('@')) return '';
  if (/\p{L}/u.test(q)) return q.length < 2 ? 'اكتب حرفين على الأقل عشان تدوّر في كل الشاتات.' : '';
  return q.replace(/\D/g, '').length < 7 ? 'اكتب 7 أرقام على الأقل عشان تدوّر في كل الشاتات.' : '';
}

function SearchResults({ q, local, activeId, onOpen }: { q: string; local: Chat[]; activeId: string | null; onOpen: OpenChat }) {
  const hint = searchHint(q);
  const { data, error, loading, retry } = useApi<{ chats: Found[] }>(hint ? null : `/chat-lookup?phone=${encodeURIComponent(q)}`);
  const rest = (data?.chats ?? []).filter((f) => !local.some((c) => c.chatId === f.chatId && c.accountId === f.accountId));
  const nothing = !local.length && data && !rest.length;
  return (
    <>
      {local.length > 0 && <><p className="px-3 pt-1 pb-2 text-xs text-muted">في الفترة دي</p><ChatRows chats={local} activeId={activeId} onOpen={onOpen} /></>}
      {hint ? <p className="px-3 py-4 text-muted">{hint}</p>
        : error ? <LoadError message={error} onRetry={retry} />
        : loading ? <div role="status" className="space-y-2 p-3"><span className="sr-only">جاري البحث</span><Skeleton className="h-12" /><Skeleton className="h-12" /></div>
        : nothing ? <Empty>{/^@?[a-z0-9._]+$/i.test(q) ? 'مفيش شات بالاسم ده. لو ده اسم المستخدم في واتساب، دوّر باسم الطالب أو رقمه.' : 'مفيش شات بالبحث ده. راجع الاسم أو الرقم وجرّب تاني.'}</Empty>
        : rest.length > 0 && (
          <>
            <p className="px-3 pt-4 pb-2 text-xs text-muted">في باقي الشاتات{data!.chats.length >= 30 && '، أول 30 بس. اكتب الاسم أوضح'}</p>
            <ul className="space-y-0.5">
              {rest.map((f) => (
                <li key={`${f.chatId}-${f.accountId}`}>
                  <button type="button" aria-current={f.chatId === activeId || undefined} onClick={() => onOpen(f)} className={`flex w-full items-center gap-3 rounded-md px-3 py-3 text-start transition-colors duration-150 ${f.chatId === activeId ? 'bg-track' : 'hover:bg-subtle'}`}>
                    <Avatar name={f.customer} className="size-10" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium"><bdi>{f.customer || f.customerPhone || 'رقم غير معروف'}</bdi></span>
                      <span className="block truncate text-muted">{f.accountName}، {count(f.msgs, 'رسالة', 'رسالتين', 'رسايل').replace('رسالة واحد', 'رسالة واحدة')}</span>
                      <span className="block truncate text-xs text-muted">آخر رسالة {stamp(f.lastAt)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
    </>
  );
}

/** بيبدأ من آخر رسالة، وبيفضل تحت لما رسالة جديدة توصل لو المستخدم كان تحت. */
function ThreadPane({ data, target, onChanged }: { data: FullChat; target: Target; onChanged: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [low, setLow] = useState(true);
  const down = (behavior: ScrollBehavior) => ref.current?.scrollTo({ top: ref.current.scrollHeight, behavior });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { if (low) down('auto'); }, [data.messages.length]);
  return (
    <div className="relative min-h-0 flex-1">
      <div ref={ref} tabIndex={0} role="region" aria-label="رسايل الشات" onScroll={(e) => { const el = e.currentTarget; setLow(el.scrollHeight - el.scrollTop - el.clientHeight < 80); }} className="h-full overflow-y-auto overscroll-contain px-4 pb-5 sm:px-6">
        <Thread data={data} target={target} onChanged={onChanged} />
      </div>
      <motion.button type="button" aria-label="آخر الشات" title="آخر الشات" tabIndex={low ? -1 : 0} aria-hidden={low} onClick={() => down('smooth')} initial={false} animate={{ opacity: low ? 0 : 1, y: low ? 8 : 0 }} transition={{ duration: 0.15 }}
        className={`absolute bottom-4 left-1/2 -ms-5 flex size-10 -translate-x-1/2 items-center justify-center rounded-full bg-surface shadow-pop ${low ? 'pointer-events-none' : ''}`}><ArrowDown size={18} /></motion.button>
    </div>
  );
}

function ChatPane({ chatId, accountId, version, onBack, move }: { chatId: string; accountId: string | null; version: number; onBack: () => void; move: ReactNode }) {
  const { data, error, retry, refresh } = useChat(chatId, accountId, version);
  const [tab, setTab] = useState<'chat' | 'review'>('chat');
  const [target, setTarget] = useState<Target>(null);
  const back = <IconButton label="رجوع للشاتات" className="lg:hidden" onClick={onBack}><ArrowRight size={18} /></IconButton>;
  if (!data) return <div className="flex h-full flex-col p-4 sm:p-6">{back}<div className="flex flex-1 flex-col pt-4">{error ? <LoadError message={error} onRetry={retry} /> : <ChatLoading />}</div></div>;
  return (
    <motion.div className="flex h-full min-h-0 flex-col" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, ease: EASE }}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-3 px-4 py-4 sm:px-6">
        {back}
        <div className="min-w-0 flex-1"><ChatHead chat={data.chat} /></div>
        <Segmented label="المعروض" value={tab} options={[{ value: 'chat', label: 'الشات' }, { value: 'review', label: 'التقييم' }]} onChange={setTab} className="flex w-full bg-subtle sm:w-auto xl:hidden [&>button]:flex-1" />
        {move}
      </div>
      <div className="flex min-h-0 flex-1">
        <div className={`min-w-0 flex-1 flex-col ${tab === 'chat' ? 'flex' : 'hidden'} xl:flex`}><ThreadPane data={data} target={target} onChanged={refresh} /></div>
        <aside aria-label="تقييم واتسي" className={`min-h-0 w-full overflow-y-auto border-line px-4 pt-1 pb-6 sm:px-6 xl:block xl:w-92 xl:shrink-0 xl:border-s 2xl:w-108 ${tab === 'review' ? 'block' : 'hidden'}`}>
          <Evaluation data={data} onChanged={refresh} onShow={(key) => { setTab('chat'); setTarget({ key, at: Date.now() }); }} />
        </aside>
      </div>
    </motion.div>
  );
}

export function Chats() {
  const { period, rep, chat, chatRep, show, sort, q, update } = useFilters();
  const { version, offline } = useLive();
  const wide = useMedia('(min-width: 1024px)');
  const query = `days=${period.days}${rep ? `&accountId=${encodeURIComponent(rep)}` : ''}`;
  const now = useApi<{ chats: Chat[]; pending: number }>(`/qc-chats?refresh=0&${query}`, version);
  const { data, error } = useHeld({ data: now.data, error: now.error }, !now.loading);
  const accounts = useApi<{ accounts: { id: string; name: string }[] }>('/accounts');

  const chats = data?.chats;
  const filter = useMemo(() => chatFilter(show), [show]);
  const filters = CHAT_FILTERS.includes(filter) ? CHAT_FILTERS : [...CHAT_FILTERS, filter];
  const shown = useMemo(() => sortChats((chats ?? []).filter(filter.test), sort === 'new'), [chats, filter, sort]);
  const [text, setText] = useState(q);
  // لو البحث اتغير من الرابط (رجوع أو ضغطة على القايمة) الخانة تمشي معاه.
  const [synced, setSynced] = useState(q);
  if (q !== synced) { setSynced(q); setText(q); }
  const search = q.trim();
  const local = useMemo(() => {
    if (!search) return [];
    const digits = latin(search).replace(/\D/g, '').replace(/^0+/, '');
    const byName = /\p{L}/u.test(search);
    return sortChats((chats ?? []).filter((c) => search.includes('@') ? c.chatId.toLowerCase().startsWith(search.toLowerCase()) : byName ? norm(c.customer).includes(norm(search)) : digits.length > 2 && c.customerPhone.replace(/\D/g, '').includes(digits)));
  }, [chats, search]);

  useEffect(() => {
    if (text === q) return;
    const timer = window.setTimeout(() => update({ q: text || null }, true), 350);
    return () => window.clearTimeout(timer);
  });

  // على الشاشة الكبيرة فيه مكان للشات، فأول شات بيتفتح لوحده.
  const first = shown[0];
  useEffect(() => {
    if (wide && !chat && !search && !now.loading && first) update({ chat: first.chatId, chatRep: first.accountId }, true);
  });

  const open: OpenChat = (c) => update({ chat: c.chatId, chatRep: c.accountId }, wide);
  const covered = !wide && !!chat;
  useEffect(() => {
    if (!covered) return;
    document.documentElement.style.overflow = 'hidden';
    return () => { document.documentElement.style.overflow = ''; };
  }, [covered]);
  const list = search ? local : shown;
  const at = list.findIndex((c) => c.chatId === chat && (!chatRep || c.accountId === chatRep));
  const step = (by: number) => { const next = list[at + by]; if (next) open(next); };

  return (
    <div className="flex flex-col lg:h-[calc(100dvh-11.5rem-env(safe-area-inset-bottom))] rail:h-[calc(100dvh-3rem)]">
      {/* على الموبايل الشات بيغطي الشاشة والقايمة بتفضل تحته في مكانها. */}
      <div inert={covered}>
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-medium">الشاتات</h1>
            <p className="text-muted">{rangeLabel(periodRange(period.key))}</p>
          </div>
          <Filters period={period.key} rep={rep} reps={accounts.data?.accounts ?? []} onChange={(c) => update({ ...c, chat: null, chatRep: null })} />
        </header>
        {(offline || (error && data)) && <OfflineNotice />}
        <PendingNotice key={query} pending={data?.pending ?? 0} query={query} />
        <div className="-mx-4 mt-4 overflow-x-auto px-4 py-1 [scrollbar-width:none] lg:mx-0 lg:overflow-visible lg:px-0">
          <Segmented label="الشاتات المعروضة" value={filter.key} onChange={(key) => { setText(''); update({ show: key === 'all' ? null : key, q: null, chat: null, chatRep: null }); }} className="flex w-fit bg-surface shadow-card"
            options={filters.map((f) => ({ value: f.key, label: f.label, extra: chats && <span className="ms-2 opacity-70"><Num value={chats.filter(f.test).length} /></span> }))} />
        </div>
      </div>

      <div className="mt-4 grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[21rem_minmax(0,1fr)] 2xl:grid-cols-[25rem_minmax(0,1fr)]">
        <section aria-label="قايمة الشاتات" inert={covered} className="flex min-h-0 flex-col rounded-lg bg-surface shadow-card">
          <div className="relative p-3 pb-2">
            <Search size={17} aria-hidden="true" className="pointer-events-none absolute start-7 top-1/2 -translate-y-1/2 text-muted" />
            <input type="text" role="searchbox" aria-label="بحث في كل الشاتات" placeholder="اسم الطالب أو رقمه أو الـ ID" value={text} onChange={(e) => setText(e.target.value)}
              className="h-11 w-full rounded-full bg-subtle ps-11 pe-11 text-sm pointer-coarse:text-base transition-shadow focus:ring-2 focus:ring-action focus:outline-none" />
            {text && <IconButton label="مسح البحث" className="absolute end-4 top-1/2 -translate-y-1/2" onClick={() => { setText(''); update({ q: null }, true); }}><X size={16} /></IconButton>}
          </div>
          {!search && !!shown.length && (
            <div className="flex items-center justify-between px-6 pb-1 text-muted">
              <span>{chatsCount(shown.length)}</span>
              <button type="button" onClick={() => update({ sort: sort === 'new' ? null : 'new' }, true)} className="-me-2 inline-flex h-8 pointer-coarse:h-11 items-center gap-1.5 rounded-full px-2 text-xs font-medium transition-colors hover:bg-subtle hover:text-ink"><ArrowUpDown size={14} aria-hidden="true" />{sort === 'new' ? 'الأحدث الأول' : 'الأقل تقييم الأول'}</button>
            </div>
          )}
          <motion.div layoutScroll className={`flex min-h-0 flex-1 flex-col px-3 pb-3 transition-opacity duration-200 lg:overflow-y-auto ${now.loading ? 'opacity-60 delay-200' : ''}`}>
            {search ? <SearchResults key={search} q={search} local={local} activeId={chat} onOpen={open} />
              : !chats ? (error ? <LoadError message={error} onRetry={now.retry} /> : <div role="status" className="space-y-2 p-3"><span className="sr-only">جاري تحميل الشاتات</span>{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-14" />)}</div>)
              : shown.length ? <ChatRows key={`${query}-${filter.key}-${sort}`} chats={shown} activeId={chat} onOpen={open} />
              : <Empty>{chats.length ? filter.empty : 'مفيش شاتات متقيّمة في الفترة دي. اختار فترة أطول، أو دوّر باسم الطالب.'}</Empty>}
          </motion.div>
        </section>

        <section aria-label="الشات" className={`min-h-0 overflow-hidden bg-surface max-lg:fixed max-lg:inset-0 max-lg:z-40 max-lg:safe-x max-lg:safe-t max-lg:safe-b lg:rounded-lg lg:shadow-card ${chat ? '' : 'hidden lg:flex'}`}>
          {chat ? (
            <ChatPane key={`${chat}-${chatRep}`} chatId={chat} accountId={chatRep} version={version} onBack={() => update({ chat: null, chatRep: null })}
              move={at >= 0 && list.length > 1 && (
                <div className="hidden lg:flex">
                  <IconButton label="الشات اللي قبله" disabled={at === 0} onClick={() => step(-1)} className="disabled:opacity-40"><ChevronUp size={18} /></IconButton>
                  <IconButton label="الشات اللي بعده" disabled={at === list.length - 1} onClick={() => step(1)} className="disabled:opacity-40"><ChevronDown size={18} /></IconButton>
                </div>
              )} />
          ) : <Empty>{chats && !first ? 'مفيش شات يتعرض هنا.' : 'اختار شات من القايمة.'}</Empty>}
        </section>
      </div>
    </div>
  );
}

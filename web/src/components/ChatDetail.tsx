import { ArrowLeft, Copy } from 'lucide-react';
import { motion, MotionGlobalConfig } from 'motion/react';
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { copyText } from '../lib/copy';
import { clock, dayLong, latin, num, stamp } from '../lib/format';
import { SEVERITIES } from '../lib/alerts';
import { AXES, CONDUCT, DEALS, PACKAGES, STAGES, UNANSWERED, VIOLATIONS, humanize } from '../lib/labels';
import { band, type Qc, type Question } from '../lib/qc';
import { useApi } from '../lib/useApi';
import { Avatar, LoadError, Pill } from './Box';
import { IconButton } from './Button';
import { ChatSync, type SyncState } from './ChatSync';
import { DisputeReview } from './DisputeReview';
import { useFeedback } from './Feedback';
import { Bar, Steps } from './Meters';
import { EASE, Num } from './Motion';
import { VoicePlayer } from './VoicePlayer';

export type Message = { id: string; type: 'text' | 'audio'; sender: string; text: string; transcript: string; durationSec: number; displayTime: string; date: string; changes: { kind: 'deleted' | 'edited'; newText: string; at: string }[] };
export type FullChat = {
  chat: {
    chatId: string; accountId: string; accountName: string; customer: string; customerPhone: string; firstAt: string; lastAt: string;
    counts: { total: number; sales: number; customer: number; voices: number; untranscribed: number };
    qc: (Qc & { score: number | null; evaluatedAt: string; disputed: boolean; disputeNote: string; disputedBy: string }) | null;
    changes: { deleted: number; edited: number };
    sync: SyncState;
  };
  messages: Message[];
};
export type Target = { key: string; at: number } | null;

/** أول فتح للشات بيطلب مراجعته مع واتساب، والتحديثات بعد كده من غير طلب جديد.
    طول ما فيه مراجعة أو إعادة تقييم شغالة بيحدّث كل 5 ثواني، وبيقف بعد 10 دقايق. */
export function useChat(chatId: string, accountId: string | null, version: number) {
  const [tick, setTick] = useState(0);
  const path = `/full-chat?chatId=${encodeURIComponent(chatId)}${accountId ? `&accountId=${encodeURIComponent(accountId)}` : ''}`;
  const result = useApi<FullChat>(path, version + tick, `${path}&sync=0`);
  const chat = result.data?.chat;
  const busy = chat?.sync?.status === 'pending' || chat?.sync?.status === 'running' || !!chat?.qc?.disputed;
  useEffect(() => {
    if (!busy) return;
    let left = 120;
    const timer = window.setInterval(() => { if (left-- <= 0) window.clearInterval(timer); else if (!document.hidden) setTick((n) => n + 1); }, 5000);
    return () => window.clearInterval(timer);
  }, [busy, path]);
  return { ...result, refresh: () => setTick((n) => n + 1) };
}

const keyOf = (m: Message) => `${m.type}-${m.id}`;
const plain = (text: string) => text.replace(/[\s«»"'.,،؟?!…]+/g, ' ').trim();

/** الاقتباس بيبقى جزء من نص الرسالة. لو اتكرر، الوقت بيحدد أنهي واحدة. */
function findMessage(messages: Message[], quote: string | undefined, time: string | undefined) {
  const wanted = plain(quote ?? '');
  if (wanted.length < 2) return null;
  const hits = messages.filter((m) => plain(m.type === 'audio' ? m.transcript : m.text).includes(wanted));
  const hit = hits.find((m) => time && clock(m.displayTime) === clock(time)) ?? hits[0];
  return hit ? keyOf(hit) : null;
}

/** السؤال ممكن يبقى متلخص بكلام تاني، فبندوّر بوقته، وبعدها برد السيلز عليه. */
function findQuestion(messages: Message[], q: Question) {
  const direct = findMessage(messages, q.question, q.time);
  if (direct) return direct;
  const same = q.time ? messages.filter((m) => m.sender !== 'sales' && clock(m.displayTime) === clock(q.time)) : [];
  return same.length === 1 ? keyOf(same[0]) : findMessage(messages, q.salesReply, undefined);
}

export function ChatHead({ chat }: { chat: FullChat['chat'] }) {
  const { toast } = useFeedback();
  const copy = async () => {
    const done = await copyText(chat.customerPhone.replace(/\s/g, ''));
    toast(done ? 'الرقم اتنسخ.' : 'الرقم متنسخش. حدده وانسخه بإيدك.', !done);
  };
  return (
    <div className="flex min-w-0 items-center gap-3">
      <Avatar name={chat.customer} className="size-11" />
      <div className="min-w-0">
        <h2 className="truncate text-base font-medium"><bdi>{chat.customer || chat.customerPhone || 'رقم غير معروف'}</bdi></h2>
        <p className="flex flex-wrap items-center gap-x-1 text-muted">
          {chat.customer && chat.customerPhone && <bdi dir="ltr" className="whitespace-nowrap">{chat.customerPhone}</bdi>}
          {chat.customerPhone && <IconButton label="نسخ الرقم" className="size-7" onClick={() => void copy()}><Copy size={14} /></IconButton>}
          <span className="truncate">مع {chat.accountName}</span>
        </p>
      </div>
    </div>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return <section className="mt-8"><h3 className="mb-3 text-base font-medium">{title}</h3>{children}</section>;
}

const ShowInChat = ({ onClick }: { onClick: () => void }) => (
  <button type="button" onClick={onClick} className="group -ms-2 mt-1 inline-flex h-8 pointer-coarse:h-11 items-center gap-1.5 rounded-full px-2 text-xs font-medium text-muted transition-colors hover:bg-subtle hover:text-ink">عرض في الشات<ArrowLeft size={14} aria-hidden="true" className="transition-transform duration-150 group-hover:-translate-x-0.5" /></button>
);

/** تقييم واتسي للشات. onShow بتوديك للرسالة نفسها. */
export function Evaluation({ data: { chat, messages }, onShow, onChanged }: { data: FullChat; onShow: (key: string) => void; onChanged: () => void }) {
  const { qc, counts } = chat;
  const info = (
    <Part title="بيانات الشات">
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 [&>dt]:text-muted">
        <dt>أول رسالة</dt><dd>{stamp(chat.firstAt)}</dd>
        <dt>آخر رسالة</dt><dd>{stamp(chat.lastAt)}</dd>
        <dt>الرسايل</dt><dd>{num(counts.total)}، منهم {num(counts.sales)} من السيلز و{num(counts.customer)} من الطالب</dd>
        {counts.voices > 0 && <><dt>الفويسات</dt><dd>{num(counts.voices)}{counts.untranscribed > 0 && `، منهم ${num(counts.untranscribed)} لسه متفرغوش`}</dd></>}
        {chat.changes.deleted > 0 && <><dt>رسايل اتمسحت</dt><dd>{num(chat.changes.deleted)}</dd></>}
        {chat.changes.edited > 0 && <><dt>رسايل اتعدلت</dt><dd>{num(chat.changes.edited)}</dd></>}
        {qc?.evaluatedAt && <><dt>آخر تقييم</dt><dd>{stamp(qc.evaluatedAt)}</dd></>}
        <dt>ID</dt><dd className="min-w-0 break-all"><bdi dir="ltr">{chat.chatId}</bdi></dd>
      </dl>
    </Part>
  );
  if (!qc) return <><p className="text-base font-medium">الشات ده لسه من غير تقييم</p><p className="mt-1 text-muted">التقييم بيظهر بعد ما الكلام يهدى.</p>{info}</>;

  const score = qc.evidenceStatus === 'insufficient' ? null : qc.score;
  const dispute = <DisputeReview key={chat.chatId} chatId={chat.chatId} accountId={chat.accountId} disputed={qc.disputed} note={qc.disputeNote} by={qc.disputedBy} onSent={onChanged} />;
  const pack = PACKAGES[qc.packageDiscussed ?? ''];
  const deal = DEALS.find((d) => d.key === qc.deal?.status);
  const dealText = deal && (qc.deal?.evidence || qc.deal?.reason || qc.deal?.blocker || qc.deal?.history);
  const dealKey = findMessage(messages, qc.deal?.evidence, qc.deal?.evidenceTime);
  const questions = (qc.unansweredQuestions ?? []).filter((q) => q.status !== 'answered');
  const stage = qc.journeyStage ?? 0;
  const axes = AXES.map((a) => ({ ...a, score: qc.axes?.find((x) => x.key === a.key)?.score ?? null }));
  return (
    <>
      <p className="flex items-baseline gap-2">
        <span className="text-3xl font-medium">{score === null ? '—' : <Num value={score} />}</span>
        <span className="flex-1 text-muted">{score !== null && 'من 100'}</span>
        <span className="self-center"><Pill tone={band(score).tone}>{band(score).label}</Pill></span>
      </p>
      {score !== null && <Bar share={score / 100} className="mt-3 h-1.5" />}
      {qc.disputed && dispute}
      {(qc.brief || qc.summary) && <p className="mt-4">{humanize(qc.brief || qc.summary)}</p>}

      <div className="mt-6">
        <p className="mb-2 flex justify-between gap-3"><span><span className="text-muted">وصل لـ </span><span className="font-medium">{STAGES[stage] ?? STAGES[0]}</span></span><span className="shrink-0 text-muted tabular-nums">{stage} من {STAGES.length - 1}</span></p>
        <Steps at={stage} of={STAGES.length - 1} />
      </div>
      <dl className="mt-5 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 [&>dt]:text-muted">
        <dt>الخطوة الجاية</dt>
        <dd>{qc.nextStep?.defined ? `${qc.nextStep.description ?? ''}${qc.nextStep.due ? ` (${latin(qc.nextStep.due)})` : ''}` : <span className="text-warning">مفيش خطوة متفق عليها</span>}</dd>
        {deal && !dealText && <><dt>الصفقة</dt><dd>{deal.title}{qc.deal?.probability ? `، احتمال ${qc.deal.probability}%` : ''}</dd></>}
        {pack && <><dt>الباقة</dt><dd>{pack.name}، {num(pack.price)} جنيه</dd></>}
        {(qc.priceQuoted || qc.priceCorrect === false) && <><dt>السعر اللي اتقال</dt><dd>{latin(qc.priceQuoted) || 'مش واضح'}{qc.priceCorrect === false && <span className="font-medium text-danger">، غلط</span>}</dd></>}
      </dl>

      {dealText && qc.deal && (
        <Part title="الصفقة">
          <p className="flex items-baseline justify-between gap-3"><span className="font-medium">{deal.title}</span>{!!qc.deal.probability && <span className="shrink-0 text-muted">احتمال القفل {qc.deal.probability}%</span>}</p>
          {qc.deal.reason && <p className="mt-1">{humanize(qc.deal.reason)}</p>}
          {qc.deal.evidence && <p className="mt-2 rounded-md bg-subtle px-3 py-2"><span className="block text-xs text-muted">{qc.deal.evidenceSource === 'voice' ? 'الطالب قال في فويس' : 'الطالب كتب'}{qc.deal.evidenceTime && `، ${stamp(qc.deal.evidenceTime)}`}</span>«{qc.deal.evidence}»</p>}
          {dealKey && <ShowInChat onClick={() => onShow(dealKey)} />}
          {(qc.deal.history || qc.deal.blocker) && (
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 [&>dt]:text-muted">
              {qc.deal.blocker && <><dt>المانع</dt><dd>{humanize(qc.deal.blocker)}</dd></>}
              {qc.deal.history && <><dt>الموقف اتغير</dt><dd>{latin(qc.deal.history)}</dd></>}
            </dl>
          )}
        </Part>
      )}
      {!!qc.conduct?.flags?.length && (
        <Part title="سلوك محتاج مراجعة">
          <ul className="space-y-4">
            {qc.conduct.flags.map((f, i) => {
              const key = findMessage(messages, f.quote, f.time);
              const level = SEVERITIES.find((s) => s.key === f.severity);
              return <li key={i}><p className="flex items-center justify-between gap-3"><span className="font-medium">{CONDUCT[f.type] ?? 'تصرف محتاج مراجعة'}</span>{level && <Pill tone={level.tone}>{level.label}</Pill>}</p><p className="mt-1">{f.quoteFrom === 'customer' ? 'الطالب قال' : 'السيلز قال'}: «{f.quote}»</p>{f.explanation && <p className="mt-1 text-muted">{humanize(f.explanation)}</p>}{key && <ShowInChat onClick={() => onShow(key)} />}</li>;
            })}
          </ul>
        </Part>
      )}
      <Part title="المخالفات">
        {!qc.violations?.length ? <p className="text-muted">مفيش مخالفات في الشات ده.</p> : (
          <ul className="space-y-5">
            {qc.violations.map((v, i) => {
              const key = findMessage(messages, v.quote, v.time);
              return (
                <li key={i} className="border-t border-line pt-5 first:border-0 first:pt-0">
                  <p className="flex items-baseline justify-between gap-3"><span className="font-medium text-danger">{VIOLATIONS[v.code] ?? 'مخالفة'}</span>{v.time && <span className="shrink-0 text-xs text-muted">{clock(v.time)}</span>}</p>
                  {v.quote && <p className="mt-1">{v.quoteFrom === 'customer' ? 'الطالب سأل' : 'السيلز قال'}: «{v.quote}»</p>}
                  {v.explanation && <p className="mt-1 text-muted">{humanize(v.explanation)}</p>}
                  {v.betterReply && <p className="mt-2 rounded-md bg-success-soft px-3 py-2 text-success">الأصح: «{v.betterReply}»</p>}
                  {key && <ShowInChat onClick={() => onShow(key)} />}
                </li>
              );
            })}
          </ul>
        )}
      </Part>
      {!!questions.length && (
        <Part title="أسئلة من غير إجابة">
          <ul className="space-y-4">
            {questions.map((q, i) => {
              const key = findQuestion(messages, q);
              return <li key={i}><p>«{q.question}»</p><p className="text-muted">{UNANSWERED[q.status] ?? 'محتاج إجابة'}{q.inPlaybook === false && '، والإجابة مش في الـ Playbook'}</p>{q.salesReply && <p className="mt-1">السيلز قال: «{q.salesReply}»</p>}{q.playbookAnswer && <p className="mt-2 rounded-md bg-success-soft px-3 py-2 text-success">الإجابة في الـ Playbook: {q.playbookAnswer}</p>}{key && <ShowInChat onClick={() => onShow(key)} />}</li>;
            })}
          </ul>
        </Part>
      )}
      {!!qc.strengths?.length && <Part title="بيعمل كويس"><ul className="space-y-1">{qc.strengths.map((s, i) => <li key={i}>{humanize(s)}</li>)}</ul></Part>}
      {score !== null && (
        <Part title="الدرجة جت منين">
          <ul className="space-y-3">
            {axes.map((a) => (
              <li key={a.key}>
                <p className="mb-1.5 flex justify-between gap-3"><span className={a.score === null ? 'text-muted' : ''}>{a.title}</span><span className="shrink-0 text-muted tabular-nums">{a.score === null ? 'مش متقيّم' : `${a.score} من ${a.weight}`}</span></p>
                {a.score !== null && <Bar share={a.score / a.weight} className="h-1.5" />}
              </li>
            ))}
          </ul>
        </Part>
      )}
      {!qc.disputed && dispute}
      {info}
    </>
  );
}

export function Thread({ data: { chat, messages }, target, onChanged }: { data: FullChat; target: Target; onChanged: () => void }) {
  const notes = useMemo(() => {
    const map = new Map<string, string[]>();
    const add = (key: string | null, label: string) => { if (key) map.set(key, [...new Set([...(map.get(key) ?? []), label])]); };
    for (const v of chat.qc?.violations ?? []) add(findMessage(messages, v.quote, v.time), VIOLATIONS[v.code] ?? 'مخالفة');
    for (const q of chat.qc?.unansweredQuestions ?? []) if (q.status !== 'answered') add(findQuestion(messages, q), 'سؤال من غير إجابة');
    return map;
  }, [chat.qc, messages]);

  useEffect(() => {
    if (target) document.getElementById(`msg-${target.key}`)?.scrollIntoView({ block: 'center', behavior: MotionGlobalConfig.skipAnimations ? 'auto' : 'smooth' });
  }, [target]);

  return (
    <>
    <ChatSync chatId={chat.chatId} accountId={chat.accountId} sync={chat.sync} onAsked={onChanged} />
    <ol className="space-y-2">
      {messages.map((m, i) => {
        const key = keyOf(m);
        const sales = m.sender === 'sales';
        const flags = notes.get(key);
        return (
          <Fragment key={key}>
            {m.date !== messages[i - 1]?.date && <li className="py-3 text-center text-xs text-muted">{dayLong(m.date)}</li>}
            <li id={`msg-${key}`} className={`relative w-fit max-w-[85%] ${sales ? '' : 'ms-auto'}`}>
              {target?.key === key && <motion.span key={target.at} aria-hidden="true" className="pointer-events-none absolute -inset-1.5 rounded-xl border-2 border-mark-bad" initial={{ opacity: 0 }} animate={{ opacity: [0, 1, 1, 0] }} transition={{ duration: 2.4, times: [0, 0.15, 0.7, 1] }} />}
              <div className={`rounded-lg px-4 py-2.5 ${sales ? 'rounded-ss-sm bg-action text-on-action' : 'rounded-se-sm bg-subtle'}`}>
                {m.type === 'audio' && <VoicePlayer id={m.id} seconds={m.durationSec} dark={sales} className="mb-2 mt-1" />}
                <p dir="auto" className="whitespace-pre-wrap break-words">{m.type === 'audio' ? m.transcript || 'الفويس لسه متفرّغش' : m.text}</p>
                <p className={`mt-0.5 text-xs ${sales ? 'text-on-action-muted' : 'text-muted'}`}><span className="sr-only">{sales ? 'السيلز، ' : 'الطالب، '}</span>{clock(m.displayTime)}</p>
              </div>
              {flags && <p className={`mt-1 text-xs font-medium text-danger ${sales ? '' : 'text-end'}`}>{flags.join('، ')}</p>}
              {m.changes?.map((c, n) => <p key={n} className={`mt-1 text-xs break-words text-muted ${sales ? '' : 'text-end'}`}><span className="font-medium text-danger">{sales ? 'السيلز' : 'الطالب'} {c.kind === 'deleted' ? 'مسح الرسالة دي' : 'عدّل الرسالة دي'}</span> {stamp(c.at)}{c.kind === 'edited' && c.newText && <>، وبقت: «{c.newText}»</>}</p>)}
            </li>
          </Fragment>
        );
      })}
    </ol>
    </>
  );
}

/** شكل الشات وهو بيحمّل. بيظهر بعد لحظة، فالتحميل السريع مبيعملش وميض. */
export function ChatLoading() {
  return (
    <motion.div role="status" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.2 }} className="animate-loading space-y-3">
      <span className="sr-only">جاري تحميل الشات</span>
      {['w-1/2', 'ms-auto w-2/5', 'w-3/5', 'ms-auto w-1/3', 'w-2/5'].map((c, i) => <div key={i} className={`h-14 rounded-lg bg-track ${c}`} />)}
    </motion.div>
  );
}

/** الشات والتقييم تحت بعض، للوحة الجانبية. focus بيفتح على رسالة: مفتاحها، أو «q:» وبعدها جزء من كلامها. */
export function ChatDetail({ chatId, accountId, version, focus = null }: { chatId: string; accountId: string | null; version: number; focus?: string | null }) {
  const { data, error, retry, refresh } = useChat(chatId, accountId, version);
  const [target, setTarget] = useState<Target>(null);
  const quote = focus?.startsWith('q:') ? focus.slice(2) : null;
  const question = quote ? data?.chat.qc?.unansweredQuestions?.find((q) => q.question === quote) : undefined;
  const wanted = !data ? null : question ? findQuestion(data.messages, question) : quote ? findMessage(data.messages, quote, undefined) : focus;
  useEffect(() => { if (wanted) setTarget({ key: wanted, at: Date.now() }); }, [wanted]);
  if (!data) return <div className="px-6">{error ? <LoadError message={error} onRetry={retry} /> : <ChatLoading />}</div>;
  return (
    <motion.div className="px-6 pb-4" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, ease: EASE }}>
      <div className="pb-6"><ChatHead chat={data.chat} /></div>
      <Evaluation data={data} onChanged={refresh} onShow={(key) => setTarget({ key, at: Date.now() })} />
      <Part title="الشات"><Thread data={data} target={target} onChanged={refresh} /></Part>
    </motion.div>
  );
}

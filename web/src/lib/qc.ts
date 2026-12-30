import { AXES, VIOLATIONS } from './labels';

export type Quote = { quote: string; quoteFrom?: 'sales' | 'customer'; time?: string; explanation?: string };
export type Question = { question: string; time?: string; askedBy?: string; status: string; salesReply?: string; inPlaybook?: boolean; playbookAnswer?: string };
export type Qc = {
  summary?: string; brief?: string; evidenceStatus?: string; journeyStage?: number;
  axes?: { key: string; score: number | null }[];
  violations?: (Quote & { code: string; betterReply?: string })[];
  strengths?: string[];
  packageDiscussed?: string; priceQuoted?: string; priceCorrect?: boolean;
  unansweredQuestions?: Question[];
  nextStep?: { defined: boolean; description?: string; due?: string };
  conduct?: { flags?: (Quote & { type: string; severity: 'high' | 'medium' | 'low' })[] };
  deal?: { status: string; probability?: number; evidence?: string; evidenceTime?: string; evidenceSource?: 'text' | 'voice'; reason?: string; history?: string; blocker?: string };
};
export type Chat = {
  chatId: string; accountId: string; accountName: string; customer: string; customerPhone: string;
  score: number | null; qc: Qc; lastAt: string;
};
export type Pending = { seconds: number; chatId: string; customerName: string; customerPhone: string; lastMessage: string; unseen: boolean; closing: boolean };
export type Speed = { count: number; medianSeconds: number | null; buckets: number[] };
export type RepResponse = {
  accountId: string; accountName: string; firstReply: Speed; repeatedReplies: Speed;
  pendingSalesReplyCount: number; pendingUnseenCount: number; pending: Pending[];
};
export type Abuse = {
  id: string; chatId: string; accountId: string; accountName: string; customerName: string; customerPhone: string;
  sender: string; timestamp: string; text: string; label: string; source: 'text' | 'voice';
};
export type Voice = {
  id: string; chatId: string; accountId: string; accountName: string; customerName: string; customerPhone: string;
  sender: string; timestamp: string; durationSec: number | null; transcript: string; tone: string; abusive: boolean; failed: boolean;
};
export type Activity = {
  stats: { chats: number; total_messages: number; sales_messages: number; customer_messages: number; leadCount: number; followupCount: number };
  response: { perAccount: Record<string, RepResponse>; total: RepResponse };
  abuse: Abuse[];
};

// نفس قواعد الداشبورد القديم، عشان الأرقام تطلع واحدة.
const CRITICAL = new Set(['V05', 'V06', 'V12', 'V13', 'V15', 'V16', 'V17']);
export const isScorable = (c: Chat) => c.qc.evidenceStatus !== 'insufficient' && c.score != null && (c.qc.axes ?? []).some((a) => a.score != null);
export const isCritical = (c: Chat) => (c.qc.violations ?? []).some((v) => CRITICAL.has(v.code)) || c.qc.priceCorrect === false;
export const hasUnanswered = (c: Chat) => (c.qc.unansweredQuestions ?? []).some((q) => q.status !== 'answered');
export const noNextStep = (c: Chat) => isScorable(c) && !c.qc.nextStep?.defined;
export const isAtRisk = (c: Chat) => ['committed', 'waiting_family', 'negotiating'].includes(c.qc.deal?.status ?? '') && !c.qc.nextStep?.defined;

export type ChatFilter = { key: string; label: string; title: string; empty: string; test: (c: Chat) => boolean };
export const CHAT_FILTERS: ChatFilter[] = [
  { key: 'all', label: 'الكل', title: 'كل الشاتات', empty: '', test: () => true },
  { key: 'critical', label: 'غلطة خطيرة', title: 'شاتات فيها غلطة خطيرة', empty: 'مفيش شات فيه غلطة خطيرة في الفترة دي.', test: isCritical },
  { key: 'unanswered', label: 'سؤال من غير إجابة', title: 'شاتات فيها سؤال من غير إجابة', empty: 'كل أسئلة الطلاب اترد عليها في الفترة دي.', test: hasUnanswered },
  { key: 'nonext', label: 'من غير خطوة جاية', title: 'شاتات من غير خطوة جاية', empty: 'كل الشاتات فيها خطوة جاية متفق عليها.', test: noNextStep },
  { key: 'scored', label: 'دخل في التقييم', title: 'الشاتات اللي دخلت في التقييم', empty: 'مفيش شات فيه كلام كفاية للحكم في الفترة دي.', test: isScorable },
];

/** فلتر الشاتات من الرابط. غير الخمسة الأساسيين فيه السعر الغلط ومخالفة بعينها، وبيتفتحوا من شاشة السيلز. */
export function chatFilter(key: string | null): ChatFilter {
  if (key === 'price') return { key, label: 'سعر أو باقة غلط', title: 'شاتات فيها سعر أو باقة غلط', empty: 'مفيش شات فيه سعر أو باقة غلط في الفترة دي.', test: (c) => c.qc.priceCorrect === false };
  const code = key?.startsWith('code:') ? key.slice(5) : '';
  if (key && VIOLATIONS[code]) return { key, label: VIOLATIONS[code], title: VIOLATIONS[code], empty: 'المخالفة دي مش موجودة في الفترة دي.', test: (c) => (c.qc.violations ?? []).some((v) => v.code === code) };
  return CHAT_FILTERS.find((f) => f.key === key) ?? CHAT_FILTERS[0];
}

/** متوسط كل محور من 100 بترتيب AXES، من الشاتات اللي وصلت للمحور ده. */
export function axisShares(chats: Chat[]) {
  const scored = chats.filter(isScorable);
  return AXES.map((axis) => {
    const own = scored.map((c) => c.qc.axes?.find((a) => a.key === axis.key)?.score).filter((s): s is number => s != null);
    return own.length ? Math.round((own.reduce((a, b) => a + b, 0) / own.length / axis.weight) * 100) : null;
  });
}

export function average(chats: Chat[]) {
  const scored = chats.filter(isScorable);
  return scored.length ? Math.round(scored.reduce((sum, c) => sum + (c.score ?? 0), 0) / scored.length) : null;
}

export type Tone = 'neutral' | 'good' | 'warning' | 'danger';
export function band(score: number | null): { label: string; tone: Tone } {
  if (score === null) return { label: 'مش كفاية للحكم', tone: 'neutral' };
  if (score >= 80) return { label: 'ممتاز', tone: 'good' };
  if (score >= 65) return { label: 'جيد', tone: 'neutral' };
  if (score >= 45) return { label: 'محتاج تحسين', tone: 'warning' };
  return { label: 'ضعيف', tone: 'danger' };
}

export function topViolations(chats: Chat[]) {
  const byCode = new Map<string, number>();
  for (const chat of chats) for (const code of new Set((chat.qc.violations ?? []).map((v) => v.code))) byCode.set(code, (byCode.get(code) ?? 0) + 1);
  return [...byCode].map(([code, chats]) => ({ code, chats })).sort((a, b) => b.chats - a.chats);
}

export function groupReps(chats: Chat[]) {
  const reps = new Map<string, { id: string; name: string; chats: Chat[] }>();
  for (const chat of chats) {
    if (!reps.has(chat.accountId)) reps.set(chat.accountId, { id: chat.accountId, name: chat.accountName, chats: [] });
    reps.get(chat.accountId)!.chats.push(chat);
  }
  return [...reps.values()]
    .map((rep) => ({ ...rep, score: average(rep.chats), critical: rep.chats.filter(isCritical).length, top: topViolations(rep.chats)[0] }))
    .sort((a, b) => (a.score ?? 101) - (b.score ?? 101));
}

import { when } from './format';
import { CONDUCT } from './labels';
import type { Abuse, Chat } from './qc';

export type Severity = 'high' | 'medium' | 'low';
export const SEVERITIES = [
  { key: 'high', label: 'خطير', tone: 'danger' }, { key: 'medium', label: 'متوسط', tone: 'warning' }, { key: 'low', label: 'بسيط', tone: 'neutral' },
] as const;

export type Alert = {
  key: string; type: string; severity: Severity; fromSales: boolean; voice: boolean; quote: string; why: string; time: string; at: number;
  chatId: string; accountId: string; rep: string; student: string; msg: string;
};
export const ALERT_TYPES = [
  { key: 'threat', title: 'تهديد بالأذى' }, { key: 'insult', title: 'كلام مسيء' },
  ...Object.entries(CONDUCT).map(([key, title]) => ({ key, title })),
];
export const alertTitle = (type: string) => ALERT_TYPES.find((t) => t.key === type)?.title ?? 'تصرف محتاج مراجعة';

const RANK = { high: 0, medium: 1, low: 2 };
const plain = (text: string) => text.replace(/[\s«»"'.,،؟?!…]+/g, ' ').trim();

/** الكلام المسيء والسلوك في قايمة واحدة، الأخطر الأول وبعده الأحدث. لو نفس الجملة اتمسكت مرتين بتظهر مرة واحدة ومعاها الشرح. */
export function buildAlerts(chats: Chat[], abuse: Abuse[]): Alert[] {
  const alerts: Alert[] = abuse.map((a) => {
    const threat = /تهديد|عنيف/.test(a.label);
    const fromSales = a.sender === 'sales';
    return {
      key: `${a.source}-${a.id}`, type: threat ? 'threat' : 'insult', severity: fromSales || threat ? 'high' : 'medium', fromSales, voice: a.source === 'voice',
      quote: a.text, why: '', time: when(a.timestamp), at: Date.parse(a.timestamp), chatId: a.chatId, accountId: a.accountId, rep: a.accountName,
      student: a.customerName || a.customerPhone, msg: `${a.source === 'voice' ? 'audio' : 'text'}-${a.id}`,
    };
  });
  for (const chat of chats) {
    for (const [i, flag] of (chat.qc.conduct?.flags ?? []).entries()) {
      const quote = plain(flag.quote);
      const same = alerts.find((a) => a.chatId === chat.chatId && a.accountId === chat.accountId && !a.key.startsWith('conduct') && quote.length > 1 && plain(a.quote).includes(quote));
      if (same) {
        same.why ||= flag.explanation ?? '';
        if (RANK[flag.severity] < RANK[same.severity]) same.severity = flag.severity;
        continue;
      }
      alerts.push({
        key: `conduct-${chat.accountId}-${chat.chatId}-${i}`, type: flag.type, severity: flag.severity, fromSales: flag.quoteFrom !== 'customer', voice: false,
        quote: flag.quote, why: flag.explanation ?? '', time: `آخر رسالة ${when(chat.lastAt)}`, at: Date.parse(chat.lastAt), chatId: chat.chatId, accountId: chat.accountId, rep: chat.accountName,
        student: chat.customer || chat.customerPhone, msg: `q:${flag.quote}`,
      });
    }
  }
  return alerts.sort((a, b) => RANK[a.severity] - RANK[b.severity] || Number(b.fromSales) - Number(a.fromSales) || b.at - a.at);
}

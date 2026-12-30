import { duration, clock, when } from './format';
import { CONDUCT } from './labels';
import type { Activity, Chat } from './qc';

export type AttentionItem = {
  key: string; chatId: string; accountId: string; rank: number; danger: boolean;
  title: string; student: string; rep: string; quote: string; time: string;
};

const HOUR = 3600;

/** بند واحد لكل شات، بأخطر سبب فيه. الترتيب: إساءة سيلز، سلوك خطير، إساءة طالب، سلوك متوسط، وبعدهم المستنيين الأقدم الأول، ورسايل الشكر في الآخر. */
export function buildAttention(chats: Chat[], activity: Activity): AttentionItem[] {
  const items: AttentionItem[] = [];
  for (const a of activity.abuse) {
    const sales = a.sender === 'sales';
    items.push({
      key: `abuse-${a.source}-${a.id}`, chatId: a.chatId, accountId: a.accountId, rank: sales ? 0 : 2, danger: true,
      title: `${sales ? 'إساءة من السيلز' : 'إساءة من الطالب'}${a.source === 'voice' ? ' في فويس' : ''}`,
      student: a.customerName || a.customerPhone, rep: a.accountName, quote: a.text, time: when(a.timestamp),
    });
  }
  for (const chat of chats) {
    for (const [i, flag] of (chat.qc.conduct?.flags ?? []).entries()) {
      if (flag.severity === 'low') continue;
      items.push({
        key: `conduct-${chat.chatId}-${i}`, chatId: chat.chatId, accountId: chat.accountId, rank: flag.severity === 'high' ? 1 : 3, danger: flag.severity === 'high',
        title: CONDUCT[flag.type] ?? 'تصرف محتاج مراجعة', student: chat.customer, rep: chat.accountName, quote: flag.quote, time: clock(flag.time),
      });
    }
  }
  const waiting = Object.values(activity.response.perAccount)
    .flatMap((rep) => rep.pending.map((p) => ({ ...p, rep })))
    .filter((p) => p.seconds >= HOUR)
    .sort((a, b) => b.seconds - a.seconds);
  for (const p of waiting) {
    items.push({
      key: `wait-${p.rep.accountId}-${p.chatId}`, chatId: p.chatId, accountId: p.rep.accountId, rank: p.closing ? 5 : 4, danger: false,
      title: `مستني رد من ${duration(p.seconds)}`, student: p.customerName || p.customerPhone, rep: p.rep.accountName,
      quote: p.lastMessage.replace('🎤 ', ''), time: p.unseen ? 'الرسالة متفتحتش' : 'اتقرت ومحدش رد',
    });
  }
  const seen = new Set<string>();
  return items.sort((a, b) => a.rank - b.rank).filter((item) => {
    const id = `${item.accountId}|${item.chatId}`;
    return seen.has(id) ? false : (seen.add(id), true);
  });
}

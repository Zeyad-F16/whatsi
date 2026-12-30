import { isScorable, noNextStep } from '../../lib/qc';
import { repRows, type Data } from './blocks';

// الاسم ممكن يبدأ بـ = أو + ويتنفذ كمعادلة في Excel.
const cell = (value: string | number | null | undefined) => {
  const text = String(value ?? '');
  return `"${(typeof value === 'string' && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`;
};

export function repsCsv(data: Pick<Data, 'chats' | 'activity' | 'attendance'>, only: string) {
  const head = ['السيلز', 'التقييم من 100', 'الشاتات المتقيّمة', 'شاتات كفاية للحكم', 'غلطات خطيرة', 'من غير خطوة جاية', 'صفقات شبه مقفولة', 'قيمة الصفقات (جنيه)', 'المعتاد لأول رد (دقيقة)', 'طلاب مستنيين رد', 'طلاب جداد', 'متابعات', 'رسايل السيلز',
    'أيام اشتغلها', 'أيام المفروض يشتغلها', 'أيام غياب', 'تأخير (دقيقة)', 'تكاسل (دقيقة)', 'بونص (دقيقة)', 'أوفر تايم (دقيقة)'];
  const rows = repRows(data).filter((r) => !only || r.id === only).map((r) => {
    const reply = r.response?.firstReply.medianSeconds ?? r.response?.repeatedReplies.medianSeconds;
    const t = r.shift?.totals;
    const s = r.shift?.stats;
    return [r.name, r.score, r.chats.length, r.chats.filter(isScorable).length, r.critical, r.chats.filter(noNextStep).length, r.won.count, r.won.value, reply == null ? '' : Math.round(reply / 6) / 10, r.response?.pendingSalesReplyCount ?? 0,
      s?.leads, s?.followups, s?.salesMessages, t?.daysWorked, t?.workDays, t?.absentDays, t?.lateMin, t?.slackMin, t?.bonusMin, t?.overtimeMin];
  });
  return `\ufeff${[head, ...rows].map((row) => row.map(cell).join(',')).join('\r\n')}\r\n`;
}

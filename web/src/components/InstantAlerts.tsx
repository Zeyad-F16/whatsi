import { useEffect, useState } from 'react';
import { count, when } from '../lib/format';
import { alertText, useManagerAlerts, type ManagerAlert } from '../lib/managerAlerts';
import type { Tone } from '../lib/qc';
import { Box, Empty, LoadError, Loading, Pill } from './Box';
import { Segmented } from './Motion';

const KINDS: { key: string; label: string; tone: Tone }[] = [
  { key: 'deal_waiting', label: 'جاهز يدفع ومستني رد', tone: 'warning' },
  { key: 'wrong_price', label: 'سعر أو باقة غلط', tone: 'danger' },
  { key: 'side_deal', label: 'فلوس بره الشركة', tone: 'danger' },
  { key: 'sales_deleted', label: 'رسالة اتمسحت', tone: 'neutral' },
  { key: 'sales_edited', label: 'رسالة اتعدلت', tone: 'neutral' },
];

/** التنبيهات اللي بتوصل أول ما الحاجة تحصل، الأحدث الأول. فتح الشاشة بيعلّم عليهم إنهم اتشافوا. */
export function InstantAlerts({ rep, show, onShow, onOpen }: { rep: string; show: string | null; onShow: (key: string | null) => void; onOpen: (alert: ManagerAlert) => void }) {
  const { alerts, error, retry, seen, markSeen } = useManagerAlerts();
  // الجديد بيفضل متعلّم طول ما الشاشة مفتوحة.
  const [before] = useState(seen);
  useEffect(markSeen, [markSeen]);
  if (!alerts) return <Box title="التنبيهات الفورية">{error ? <LoadError message={error} onRetry={retry} /> : <Loading text="جاري تحميل التنبيهات" className="min-h-80" />}</Box>;
  const own = alerts.filter((a) => !rep || a.account_id === rep);
  const kinds = KINDS.filter((k) => own.some((a) => a.kind === k.key));
  const kind = kinds.find((k) => k.key === show);
  const shown = own.filter((a) => !kind || a.kind === kind.key);
  return (
    <>
      {kinds.length > 1 && (
        <div className="-mx-4 mb-3 overflow-x-auto px-4 py-1 [scrollbar-width:none]">
          <Segmented label="نوع التنبيه" value={kind?.key ?? 'all'} onChange={(key) => onShow(key === 'all' ? null : key)} className="flex w-fit bg-surface shadow-card"
            options={[{ value: 'all', label: 'الكل' }, ...kinds.map((k) => ({ value: k.key, label: k.label }))]} />
        </div>
      )}
      <Box title="التنبيهات الفورية" note={shown.length ? `${count(shown.length, 'تنبيه', 'تنبيهين', 'تنبيهات')}، الأحدث الأول` : undefined}>
        {shown.length ? (
          <ul className="-mx-3">
            {shown.map((a) => {
              const type = KINDS.find((k) => k.key === a.kind);
              const fresh = Number(a.id) > before;
              const body = (
                <>
                  <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    {type && <Pill tone={type.tone}>{type.label}</Pill>}
                    <span className="text-xs text-muted">{when(a.created_at)}{fresh && <span className="font-medium text-ink">، جديد</span>}</span>
                  </span>
                  <span className="mt-1.5 block font-medium break-words">{alertText(a.title)}</span>
                  {a.detail && <span dir="auto" className="mt-1 block break-words whitespace-pre-line text-muted">{a.detail}</span>}
                </>
              );
              return (
                <li key={a.id}>
                  {a.chat_id && a.account_id
                    ? <button type="button" onClick={() => onOpen(a)} className="block w-full rounded-md px-3 py-3.5 text-start transition-colors hover:bg-subtle">{body}</button>
                    : <div className="px-3 py-3.5">{body}</div>}
                </li>
              );
            })}
          </ul>
        ) : <Empty>{rep ? 'مفيش تنبيهات فورية للسيلز ده.' : 'مفيش تنبيهات لسه. هيظهر هنا طالب جاهز يدفع ومستني رد، أو سعر غلط، أو فلوس بره الشركة، أو رسالة السيلز مسحها.'}</Empty>}
      </Box>
    </>
  );
}

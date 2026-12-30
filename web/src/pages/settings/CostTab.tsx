import { useState } from 'react';
import { Box, Empty, LoadError, Loading } from '../../components/Box';
import { Bar } from '../../components/Meters';
import { Num, Segmented } from '../../components/Motion';
import { chatsCount, count, dayLong, num, when } from '../../lib/format';
import { useApi } from '../../lib/useApi';
import { useHeld } from '../../lib/useHeld';

type Cost = { totalCost: number; totalCalls: number; byType: { call_type: string; calls: number; failed: number; cost: number }[]; byDay: { day: string; calls: number; cost: number }[] };
type Accuracy = { evaluated: number; disputed: number; pending: number; avg_change: number | null; recent: { chat_id: string; account_id: string; account_name: string | null; user_name: string | null; note: string | null; old_score: number | null; new_score: number | null; created_at: string; resolved_at: string | null }[] };

const RANGES = [{ value: '7', label: 'آخر 7 أيام' }, { value: '30', label: 'آخر 30 يوم' }] as const;
const TYPES: Record<string, string> = { chat_qc: 'تقييم الشاتات', audio_transcription: 'تفريغ الفويسات', daily_report: 'التقرير اليومي القديم', connection_test: 'فحص الاتصال' };
const money = (usd: number) => (usd > 0 && usd < 0.01 ? 'أقل من 0.01 دولار' : `${usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} دولار`);

function Spending({ data }: { data: Cost }) {
  const [all, setAll] = useState(false);
  const top = Math.max(...data.byDay.map((d) => d.cost), 0);
  const days = all ? data.byDay : data.byDay.slice(0, 7);
  return (
    <>
      <Box title="التكلفة" note="تقدير من حجم الشغل، والفاتورة ممكن تفرق بسيط">
        {data.totalCalls ? (
          <>
            <p className="text-3xl font-medium">{money(data.totalCost)}</p>
            <p className="mt-1 text-muted">على {count(data.totalCalls, 'عملية', 'عمليتين', 'عمليات').replace('عملية واحد', 'عملية واحدة')}</p>
            <ul className="mt-6 space-y-4">
              {data.byType.map((t) => (
                <li key={t.call_type}>
                  <p className="mb-1.5 flex justify-between gap-3"><span>{TYPES[t.call_type] ?? 'شغل تاني'}</span><span className="shrink-0 tabular-nums">{money(t.cost)}</span></p>
                  <Bar share={data.totalCost ? t.cost / data.totalCost : 0} className="h-1.5" />
                  <p className="mt-1 text-xs text-muted">{num(t.calls)} عملية{t.failed > 0 && `، منهم ${num(t.failed)} مكملوش`}</p>
                </li>
              ))}
            </ul>
          </>
        ) : <Empty>واتسي معملش أي تقييم أو تفريغ في الفترة دي.</Empty>}
      </Box>
      <Box title="كل يوم" note="الأحدث الأول" order={1}>
        {days.length ? (
          <>
            <ul className="space-y-3.5">
              {days.map((d) => <li key={d.day}><p className="mb-1.5 flex justify-between gap-3"><span>{dayLong(d.day)}</span><span className="shrink-0 tabular-nums">{money(d.cost)}</span></p><Bar share={top ? d.cost / top : 0} className="h-1.5" /></li>)}
            </ul>
            {data.byDay.length > 7 && <button type="button" onClick={() => setAll(!all)} className="mt-4 h-10 w-full rounded-md font-medium text-muted transition-colors hover:bg-subtle hover:text-ink pointer-coarse:h-11">{all ? 'عرض أقل' : `عرض ${num(data.byDay.length - 7)} كمان`}</button>}
          </>
        ) : <Empty>مفيش تكلفة في الفترة دي.</Empty>}
      </Box>
    </>
  );
}

function AccuracyBox({ data }: { data: Accuracy }) {
  // نفس الشات ممكن يتعلّم عليه أكتر من مرة، فالنسبة متنزلش عن صفر.
  const share = data.evaluated ? Math.max(0, Math.floor((1 - data.disputed / data.evaluated) * 1000) / 10) : null;
  return (
    <Box title="دقة التقييم" note="من التقييمات اللي المديرين قالوا إنها غلط" order={2} className="lg:col-span-2 xl:col-span-1">
      {share === null ? <Empty>مفيش شاتات اتقيّمت في الفترة دي.</Empty> : (
        <>
          <p className="text-3xl font-medium"><Num value={share} />%</p>
          <p className="mt-1 text-muted">{data.disputed ? `من ${chatsCount(data.evaluated)} محدش اعترض عليهم. المديرين اعترضوا على ${count(data.disputed, 'تقييم', 'تقييمين', 'تقييمات')}${data.pending ? `، منهم ${num(data.pending)} لسه بيتراجعوا` : ''}.` : `محدش اعترض على أي تقييم من ${chatsCount(data.evaluated)}.`}</p>
          {data.avg_change !== null && <p className="mt-1 text-muted">الدرجة اتغيرت {num(data.avg_change)} في المتوسط بعد المراجعة.</p>}
          {!!data.recent.length && (
            <ul className="mt-5 divide-y divide-line">
              {data.recent.map((r) => (
                <li key={`${r.account_id}-${r.chat_id}-${r.created_at}`} className="py-3">
                  <p className="flex justify-between gap-3"><span className="font-medium">{r.account_name || 'سيلز'}</span><span className="shrink-0 tabular-nums">{r.resolved_at ? `من ${r.old_score ?? '—'} لـ ${r.new_score ?? '—'}` : 'بيتراجع'}</span></p>
                  {r.note && <p className="mt-0.5 break-words">«{r.note}»</p>}
                  <p className="mt-0.5 text-xs text-muted">{r.user_name && `${r.user_name}، `}{when(r.created_at)}</p>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Box>
  );
}

export function CostTab() {
  const [range, setRange] = useState<(typeof RANGES)[number]['value']>('30');
  const costNow = useApi<Cost>(`/cost?days=${range}`);
  const accuracyNow = useApi<Accuracy>(`/qc-feedback?days=${range}`);
  const { cost, accuracy } = useHeld({ cost: costNow.data, accuracy: accuracyNow.data }, !costNow.loading && !accuracyNow.loading);
  return (
    <>
      <Segmented label="الفترة" value={range} options={RANGES} onChange={setRange} className="flex w-fit bg-surface shadow-card" />
      <div className="mt-4 grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-2 xl:grid-cols-3">
        {cost ? <Spending data={cost} /> : <Box title="التكلفة">{costNow.error ? <LoadError message={costNow.error} onRetry={costNow.retry} /> : <Loading text="جاري التحميل" className="min-h-60" />}</Box>}
        {accuracy ? <AccuracyBox data={accuracy} /> : <Box title="دقة التقييم">{accuracyNow.error ? <LoadError message={accuracyNow.error} onRetry={accuracyNow.retry} /> : <Loading text="جاري التحميل" className="min-h-60" />}</Box>}
      </div>
    </>
  );
}

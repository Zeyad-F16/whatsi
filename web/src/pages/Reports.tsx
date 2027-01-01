import { ArrowLeft, Check, Download } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import paper from '../assets/khatwa/letterhead-first.jpg';
import { Box } from '../components/Box';
import { Button } from '../components/Button';
import { useFeedback } from '../components/Feedback';
import { Filters } from '../components/Filters';
import { Reveal } from '../components/Motion';
import { api, saveFile } from '../lib/api';
import type { Attendance } from '../lib/attendance';
import { periodRange, rangeDays, rangeLabel, useFilters } from '../lib/filters';
import type { Activity, Chat } from '../lib/qc';
import { useApi } from '../lib/useApi';
import { repsCsv } from './report/csv';
import { reportName } from './report/blocks';

const KINDS = [
  { key: 'brief', title: 'ملخص', text: 'صفحتين للفريق، وصفحتين لكل سيلز. مناسب للإدارة وللإرسال على واتساب.',
    parts: ['التقييم وأهم الأرقام', 'ترتيب السيلز', 'الحاجات اللي محتاجة تدخّل', 'المهارات، والغلط والرد الأصح', 'الصفقات المفتوحة'] },
  { key: 'full', title: 'تفصيلي', text: 'الملخص كله، وبعده كل حاجة حصلت في الفترة. مناسب لمراجعة سيلز وللحساب.',
    parts: ['الحضور يوم بيوم وبالدقيقة', 'البونص والأوفر تايم والخصم', 'سرعة الرد والطلاب المستنيين', 'كل الصفقات والأسئلة والفويسات', 'كل شات بتقييمه بالتفصيل'] },
] as const;

export function Reports() {
  const { period, rep, show, update } = useFilters();
  const { toast } = useFeedback();
  const navigate = useNavigate();
  const accounts = useApi<{ accounts: { id: string; name: string }[] }>('/accounts');
  const [busy, setBusy] = useState(false);
  const kind = show === 'full' ? 'full' : 'brief';
  const who = accounts.data?.accounts.find((a) => a.id === rep)?.name ?? (rep ? 'السيلز' : 'كل السيلز');
  const range = rangeLabel(periodRange(period.key));

  const open = () => void navigate(`/report?${new URLSearchParams({ period: period.key, ...(rep ? { rep } : {}), ...(kind === 'full' ? { show: 'full' } : {}) })}`);
  const excel = async () => {
    setBusy(true);
    try {
      const [qc, activity, attendance] = await Promise.all([api<{ chats: Chat[] }>(`/qc-chats?refresh=0&days=${period.days}`), api<Activity>(`/activity?period=${period.key}`), api<Attendance>(`/manager-report?period=${period.key}`)]);
      saveFile(new Blob([repsCsv({ chats: qc.chats, activity, attendance }, rep)], { type: 'text/csv;charset=utf-8' }), `${reportName(`جدول ${rep ? who : 'السيلز'}`, periodRange(period.key)).replace('تقرير ', '')}.csv`);
    } catch (err) {
      toast((err as Error).message, true);
    }
    setBusy(false);
  };

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-medium">التقارير</h1>
          <p className="text-muted">{range}</p>
        </div>
        <Filters period={period.key} rep={rep} reps={accounts.data?.accounts ?? []} onChange={(c) => update(c)} />
      </header>

      <div role="radiogroup" aria-label="نوع التقرير" className="mt-6 grid gap-4 lg:grid-cols-2">
        {KINDS.map((k, i) => {
          const on = k.key === kind;
          return (
            <Reveal key={k.key} order={i}>
              <button type="button" role="radio" aria-checked={on} onClick={() => update({ show: k.key === 'full' ? 'full' : null }, true)}
                className={`flex h-full w-full gap-5 rounded-lg bg-surface p-5 text-start shadow-card outline-2 -outline-offset-2 transition-colors sm:p-6 ${on ? 'outline-action' : 'outline-transparent hover:outline-field'}`}>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2.5">
                    <span aria-hidden="true" className={`flex size-6 items-center justify-center rounded-full ${on ? 'bg-action text-on-action' : 'border border-field'}`}>{on && <Check size={14} />}</span>
                    <span className="text-lg font-medium">{k.title}</span>
                  </span>
                  <span className="mt-2 block text-muted">{k.text}</span>
                  <ul className="mt-4 space-y-1.5">{k.parts.map((p) => <li key={p}>{p}</li>)}</ul>
                </span>
                <img src={paper} alt="" className="hidden h-44 w-auto self-center rounded-sm shadow-pop min-[420px]:block" />
              </button>
            </Reveal>
          );
        })}
      </div>

      <Reveal order={2} className="mt-4">
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg bg-action p-5 text-on-action sm:p-6">
          <div>
            <p className="text-lg font-medium">تقرير {kind === 'full' ? 'تفصيلي' : 'ملخص'}، {who}</p>
            <p className="text-on-action-muted">{range}{kind === 'full' && !rep && rangeDays(periodRange(period.key)) > 14 ? '. الملف هيبقى طويل، اختار سيلز واحد لو عايزه أقصر.' : ''}</p>
          </div>
          <button type="button" onClick={open} className="flex h-12 w-full items-center justify-center gap-2 rounded-md bg-surface px-6 text-base font-medium text-ink transition-colors hover:bg-track sm:w-auto">فتح التقرير<ArrowLeft size={18} aria-hidden="true" /></button>
        </div>
      </Reveal>

      <Box title="جدول السيلز في Excel" note="صف لكل سيلز: التقييم والشاتات والصفقات وسرعة الرد والحضور" order={3} className="mt-4"
        action={<Button variant="secondary" disabled={busy} onClick={() => void excel()}><Download size={17} aria-hidden="true" />{busy ? 'جاري التنزيل' : 'تنزيل الجدول'}</Button>}>
        <p className="text-muted">بنفس الفترة والسيلز اللي فوق.</p>
      </Box>
    </>
  );
}

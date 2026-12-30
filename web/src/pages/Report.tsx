import { ArrowRight, Download } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { LoadError, Loading } from '../components/Box';
import { Button, IconButton } from '../components/Button';
import { Segmented } from '../components/Motion';
import type { Attendance } from '../lib/attendance';
import { periodRange, rangeLabel, useFilters } from '../lib/filters';
import { cairoDay, count, dayLong } from '../lib/format';
import type { Activity, Chat } from '../lib/qc';
import { useApi } from '../lib/useApi';
import { Paper } from './report/Paper';
import { repBlocks, repRows, reportName, teamBlocks, type Data } from './report/blocks';

const PAGE_WIDTH = 794;
const KINDS = [{ value: 'brief', label: 'ملخص' }, { value: 'full', label: 'تفصيلي' }] as const;

/** تقرير PDF بهوية خطوة. مقصود إنه مختلف عن شكل واتسي: ده ورق بيخرج من الشركة. */
export function Report() {
  const { period, rep, show, update } = useFilters();
  const full = show === 'full';
  const navigate = useNavigate();
  const [pages, setPages] = useState(0);
  const [zoom, setZoom] = useState(1);
  // بيانات الفريق كله حتى لو التقرير لسيلز واحد، عشان المقارنة بالمتوسط.
  const qc = useApi<{ chats: Chat[] }>(`/qc-chats?refresh=0&days=${period.days}`);
  const activity = useApi<Activity>(`/activity?period=${period.key}`);
  const attendance = useApi<Attendance>(`/manager-report?period=${period.key}`);
  const failed = [qc, activity, attendance].filter((x) => x.error);
  const range = periodRange(period.key);

  const report = useMemo(() => {
    if (!qc.data || !activity.data || !attendance.data) return null;
    const data: Data = { chats: qc.data.chats, activity: activity.data, attendance: attendance.data, range: periodRange(period.key), periodLabel: rangeLabel(periodRange(period.key)), full };
    const ids = repRows(data).map((r) => r.id);
    const name = data.attendance.reps.find((r) => r.accountId === rep)?.accountName ?? data.chats.find((c) => c.accountId === rep)?.accountName;
    if (rep ? !ids.includes(rep) : !ids.length) return { blocks: [], name };
    return { name, blocks: rep ? repBlocks(rep, data, true) : [...teamBlocks(data), ...ids.flatMap((id) => repBlocks(id, data, false))] };
  }, [qc.data, activity.data, attendance.data, period.key, rep, full]);

  // اسم الملف اللي المتصفح بيقترحه هو عنوان الصفحة.
  useEffect(() => {
    const before = document.title;
    document.title = reportName(`${full ? 'تفصيلي ' : ''}${report?.name ?? 'المبيعات'}`, periodRange(period.key));
    return () => { document.title = before; };
  }, [report?.name, period.key, full]);

  useEffect(() => {
    const fit = () => setZoom(Math.min(1, (document.documentElement.clientWidth - 24) / PAGE_WIDTH));
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);

  return (
    <main className="min-h-dvh text-report-ink print:min-h-0">
      <style>{'@page { size: A4; margin: 0 }'}</style>
      <header className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 bg-surface px-4 py-3 shadow-card sm:px-6 print:hidden">
        <div className="flex min-w-0 flex-1 items-center sm:flex-none gap-2">
          <IconButton label="رجوع" className="-ms-2" onClick={() => void (history.state?.idx ? navigate(-1) : navigate(`/?${new URLSearchParams({ period: period.key, ...(rep ? { rep } : {}) })}`))}><ArrowRight size={20} /></IconButton>
          <div className="min-w-0">
            <h1 className="truncate font-medium text-ink">تقرير {report?.name ?? 'المبيعات'}</h1>
            <p className="truncate text-xs text-muted">{rangeLabel(range)}{pages > 0 && report?.blocks.length ? `، ${count(pages, 'صفحة', 'صفحتين', 'صفحات').replace('صفحة واحد', 'صفحة واحدة')}` : ''}</p>
          </div>
        </div>
        <Segmented label="نوع التقرير" value={full ? 'full' : 'brief'} options={KINDS} onChange={(kind) => update({ show: kind === 'full' ? 'full' : null }, true)} className="order-last flex w-full bg-subtle *:flex-1 sm:order-none sm:w-auto sm:*:flex-none" />
        <Button disabled={!pages || !report?.blocks.length} onClick={() => window.print()}><Download size={18} />حفظ PDF</Button>
      </header>
      {failed.length ? <LoadError message={failed[0].error} onRetry={() => failed.forEach((x) => x.retry())} />
        : !report ? <Loading text="جاري تجهيز التقرير" className="min-h-80" />
          : !report.blocks.length ? <p className="p-12 text-center text-muted">مفيش شغل متسجل في الفترة دي. ارجع واختار فترة أطول.</p>
            : <div style={{ zoom }} className="mx-auto w-[210mm] space-y-6 py-6 print:space-y-0 print:py-0 print:zoom-none"><Paper blocks={report.blocks} footer={`اتعمل ${dayLong(cairoDay())}`} onReady={setPages} /></div>}
    </main>
  );
}

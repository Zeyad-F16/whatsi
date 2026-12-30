import { CalendarDays, Check, ChevronDown, FileText, Users } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { PERIODS } from '../lib/filters';
import { Segmented } from './Motion';
import { Popover, menuItem } from './Popover';

type Props = {
  period: string; rep: string; reps: { id: string; name: string }[];
  onChange: (changes: Record<string, string | null>) => void;
  /** زرار شاشة التقارير بنفس الفترة والسيلز. */
  report?: boolean;
  /** قوايم مش مربوطة بفترة، زي التنبيهات الفورية. */
  noPeriod?: boolean;
};
const trigger = 'flex h-11 w-full items-center gap-2 rounded-full bg-surface px-4 text-sm font-medium shadow-card transition-colors hover:bg-subtle';

function Select({ label, icon, value, options, onChange }: { label: string; icon: ReactNode; value: string; options: { value: string; label: string }[]; onChange: (value: string) => void }) {
  return (
    <Popover label={label} className={trigger} panelClass="top-full mt-2 end-0"
      trigger={<>{icon}<span className="min-w-0 flex-1 truncate text-start">{options.find((o) => o.value === value)?.label ?? options[0].label}</span><ChevronDown size={16} className="text-muted" aria-hidden="true" /></>}>
      {(close) => options.map((o) => (
        <button key={o.value} type="button" role="menuitemradio" aria-checked={o.value === value} onClick={() => { onChange(o.value); close(); }} className={menuItem}>
          <span className="flex-1">{o.label}</span>{o.value === value && <Check size={16} aria-hidden="true" />}
        </button>
      ))}
    </Popover>
  );
}

export function Filters({ period, rep, reps, onChange, report, noPeriod }: Props) {
  const periods = PERIODS.map((p) => ({ value: p.key as string, label: p.label }));
  const pick = (key: string) => onChange({ period: key === 'today' ? null : key });
  return (
    <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto">
      {!noPeriod && <><Segmented label="الفترة" value={period} options={periods} onChange={pick} className="hidden bg-surface shadow-card xl:flex" />
      <div className="min-w-0 sm:w-48 xl:hidden">
        <Select label="الفترة" icon={<CalendarDays size={17} className="text-muted" aria-hidden="true" />} value={period} onChange={pick} options={periods} />
      </div></>}
      <div className="min-w-0 sm:w-48">
        <Select label="السيلز" icon={<Users size={17} className="text-muted" aria-hidden="true" />} value={rep} onChange={(value) => onChange({ rep: value || null })}
          options={[{ value: '', label: 'كل السيلز' }, ...reps.map((r) => ({ value: r.id, label: r.name }))]} />
      </div>
      {report && (
        <Link to={`/reports?${new URLSearchParams({ period, ...(rep ? { rep } : {}) })}`} className="col-span-2 flex h-11 items-center justify-center gap-2 rounded-full bg-action px-5 text-sm font-medium whitespace-nowrap text-on-action transition-colors hover:bg-action-strong">
          <FileText size={17} aria-hidden="true" />تقرير PDF
        </Link>
      )}
    </div>
  );
}

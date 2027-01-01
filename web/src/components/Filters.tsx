import { CalendarDays, CalendarRange, Check, ChevronDown, FileText, Users } from 'lucide-react';
import { useCallback, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { PERIODS, customRange, rangeKey, rangeShort } from '../lib/filters';
import { Segmented } from './Motion';
import { Popover, menuItem } from './Popover';
import { RangePicker } from './RangePicker';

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
  const custom = customRange(period);
  const periods = PERIODS.map((p) => ({ value: p.key as string, label: p.label }));
  // فيه زرارين بيفتحوا التقويم (كمبيوتر وتابلت)، وواحد بس بيبان في كل مرة.
  const [picker, setPicker] = useState<'wide' | 'narrow' | null>(null);
  const close = useCallback(() => setPicker(null), []);
  const apply = (range: { from: string; to: string }) => onChange({ period: rangeKey(range.from, range.to) });
  const pick = (key: string) => (key === 'custom' ? setPicker('narrow') : onChange({ period: key === 'today' ? null : key }));
  return (
    <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto">
      {!noPeriod && <><div className="relative hidden items-center gap-2 xl:flex">
        <Segmented label="الفترة" value={custom ? '' : period} options={periods} onChange={pick} className="bg-surface shadow-card" />
        <button type="button" aria-haspopup="dialog" aria-expanded={picker === 'wide'} aria-pressed={Boolean(custom)} onClick={() => setPicker((v) => (v === 'wide' ? null : 'wide'))}
          className={`flex h-11 items-center gap-2 rounded-full px-4 text-sm whitespace-nowrap shadow-card transition-colors duration-150 ${custom ? 'bg-action font-medium text-on-action hover:bg-action-strong' : 'bg-surface text-muted hover:text-ink'}`}>
          <CalendarRange size={17} aria-hidden="true" />{custom ? rangeShort(custom) : 'فترة تانية'}
        </button>
        <RangePicker open={picker === 'wide'} value={custom} onClose={close} onApply={apply} />
      </div>
      <div className="relative min-w-0 sm:w-56 xl:hidden">
        <Select label="الفترة" icon={<CalendarDays size={17} className="text-muted" aria-hidden="true" />} value={custom ? 'custom' : period} onChange={pick}
          options={[...periods, { value: 'custom', label: custom ? rangeShort(custom) : 'فترة تانية…' }]} />
        <RangePicker open={picker === 'narrow'} value={custom} onClose={close} onApply={apply} align="start-0" />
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

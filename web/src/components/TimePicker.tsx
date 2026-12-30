import { Check, ChevronDown } from 'lucide-react';
import { Popover, menuItem } from './Popover';

/** «16:30» ← «4:30 م» */
export function timeLabel(value: string) {
  const [h, m] = value.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'ص' : 'م'}`;
}
const SLOTS = Array.from({ length: 96 }, (_, i) => `${String(Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}`);

export function TimePicker({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  // لو الوقت المحفوظ مش على ربع ساعة بيفضل موجود في القايمة.
  const slots = [...new Set([...SLOTS, value])].sort();
  return (
    <div>
      <p aria-hidden="true" className="mb-2 font-medium">{label}</p>
      <Popover label={`${label}: ${timeLabel(value)}`} className="flex h-12 w-full items-center justify-between gap-2 rounded-md border border-field bg-surface px-4 text-base transition-colors hover:border-mark-3" panelClass="top-full mt-2 inset-x-0 max-h-64"
        trigger={<><span className="tabular-nums">{timeLabel(value)}</span><ChevronDown size={16} className="text-muted" aria-hidden="true" /></>}>
        {(close) => slots.map((t) => (
          <button key={t} type="button" role="menuitemradio" aria-checked={t === value} onClick={() => { onChange(t); close(); }} className={menuItem}><span className="flex-1 tabular-nums">{timeLabel(t)}</span>{t === value && <Check size={16} aria-hidden="true" />}</button>
        ))}
      </Popover>
    </div>
  );
}

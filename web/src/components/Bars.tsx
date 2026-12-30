import { num } from '../lib/format';
import { Bar } from './Meters';

/** أعمدة بالعرض، وكل صف بيفتح أو بيفلتر. مع active بتبقى فلتر. */
export function Bars({ rows, active, onPick }: { rows: { key: string; title: string; value: number }[]; active?: string | null; onPick: (key: string) => void }) {
  const most = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="-mx-3 space-y-1">
      {rows.map((r) => (
        <li key={r.key}>
          <button type="button" aria-pressed={active === undefined ? undefined : active === r.key} onClick={() => onPick(r.key)} className={`block w-full rounded-md px-3 py-2 text-start transition-colors ${active === r.key ? 'bg-track' : 'hover:bg-subtle'}`}>
            <span className="mb-1.5 flex justify-between gap-3"><span>{r.title}</span><span className="text-muted tabular-nums">{num(r.value)}</span></span>
            <Bar share={r.value / most} />
          </button>
        </li>
      ))}
    </ul>
  );
}

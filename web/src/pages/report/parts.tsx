import type { ReactNode } from 'react';
import mark from '../../assets/khatwa/mark-white.png';
import { band, type Tone } from '../../lib/qc';
import type { Block } from './Paper';

export const heading = (title: string, note?: string, gap = 24): Block => ({
  gap, keep: true,
  node: <div className="flex items-baseline gap-3 pb-3"><h3 className="text-base font-semibold text-report-navy">{title}</h3>{note && <p className="text-xs text-report-muted">{note}</p>}</div>,
});

export const TONE: Record<Tone, string> = { neutral: 'text-report-ink', good: 'text-success', warning: 'text-warning', danger: 'text-danger' };
export const Score = ({ value }: { value: number | null }) => <span className={`font-semibold tabular-nums ${value === null ? 'text-report-muted' : TONE[band(value).tone]}`}>{value ?? '—'}</span>;

/** نص طويل على كذا صف، عشان ميبقاش فيه صف أطول من الصفحة. */
export function parts(text: string, max = 1000) {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const cut = rest.lastIndexOf(' ', max);
    out.push(rest.slice(0, cut > max / 2 ? cut : max));
    rest = rest.slice(cut > max / 2 ? cut : max).trim();
  }
  return [...out, rest];
}

/** أرقام صغيرة جنب بعض. */
export const facts = (list: [label: string, value: ReactNode][]): Block => ({ node: (
  <dl className="grid auto-cols-fr grid-flow-col divide-x divide-report-line rounded-md border border-report-line">
    {list.map(([label, value]) => <div key={label} className="flex flex-col px-2 py-2.5 text-center"><dt className="order-2 text-xs text-report-muted">{label}</dt><dd className="font-semibold tabular-nums">{value}</dd></div>)}
  </dl>
) });

/** جدول صفوفه بتتوزع على الصفحات، وراسه بيتكرر. columns: عرض الأعمدة بصيغة CSS grid. */
export function table(group: string, columns: string, titles: string[], rows: ReactNode[][], start: number[] = [0], tight = false): Block[] {
  const align = (i: number) => (start.includes(i) ? 'text-start' : 'text-center');
  const head = (
    <div className="grid items-center gap-x-3 rounded-t-md bg-report-navy px-4 py-2.5 text-xs font-medium text-on-action" style={{ gridTemplateColumns: columns }}>
      {titles.map((t, i) => <span key={i} className={align(i)}>{t}</span>)}
    </div>
  );
  return rows.map((row, r) => ({
    group, head,
    node: (
      <div className={`grid items-center gap-x-3 border-x border-b border-report-line px-4 ${tight ? 'py-1' : 'py-2'} ${r === rows.length - 1 ? 'rounded-b-md' : ''}`} style={{ gridTemplateColumns: columns }}>
        {row.map((cell, i) => <div key={i} className={`min-w-0 ${align(i)}`}>{cell}</div>)}
      </div>
    ),
  }));
}

/** البوكس المتدرج بتاع خطوة، فيه الدرجة وأهم الأرقام. */
export function Hero({ score, label, note, facts }: { score: number | null; label: string; note: string; facts: { value: ReactNode; label: string; note?: string }[] }) {
  return (
    <div className="relative overflow-hidden rounded-lg bg-linear-to-l from-report-navy from-5% via-report-blue via-85% to-report-sky text-on-action">
      <img src={mark} alt="" className="absolute -end-6 -bottom-14 w-64 opacity-12" />
      <div className="relative flex items-stretch gap-8 px-6 py-5">
        <div className="w-40 shrink-0">
          <p className="text-sm">{label}</p>
          <p className="mt-1 flex items-baseline gap-2"><span className="text-3xl font-semibold tabular-nums">{score ?? '—'}</span>{score !== null && <span className="text-sm">من 100</span>}</p>
          <p className="text-sm font-medium">{band(score).label}</p>
          <p className="mt-1 text-xs">{note}</p>
        </div>
        <dl className="grid flex-1 grid-cols-2 gap-x-6 gap-y-4 border-s border-on-action/25 ps-8">
          {facts.map((f) => (
            <div key={f.label} className="flex flex-col">
              <dt className="order-2 text-xs">{f.label}</dt>
              <dd className="order-1 text-lg font-semibold tabular-nums"><bdi>{f.value}</bdi>{f.note && <span className="text-xs font-normal"> بقيمة <bdi>{f.note}</bdi></span>}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}

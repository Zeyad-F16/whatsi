import { ArrowLeft } from 'lucide-react';
import { band } from '../lib/qc';
import { Gauge } from './Meters';
import { Num } from './Motion';

/** سهم بيظهر على الكارت اللي بيتضغط. الأب لازم يبقى group. */
export const Arrow = () => <ArrowLeft size={18} aria-hidden="true" className="translate-x-1 opacity-0 pointer-coarse:translate-x-0 pointer-coarse:opacity-100 transition duration-150 group-hover:translate-x-0 group-hover:opacity-100 group-focus-visible:translate-x-0 group-focus-visible:opacity-100" />;

/** الكارت الأسود: أهم رقم في الشاشة، وواحد بس في كل شاشة. */
export function ScoreCard({ title, score, note, onClick }: { title: string; score: number | null; note: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="group flex h-full w-full flex-col rounded-lg bg-action p-5 text-start text-on-action shadow-card transition-colors hover:bg-action-strong sm:p-6">
      <span className="flex w-full items-center justify-between text-base font-medium">{title}<Arrow /></span>
      <span className="my-auto block w-full py-6">
        <Gauge share={(score ?? 0) / 100}><span className="block text-3xl font-medium">{score === null ? '—' : <Num value={score} />}</span></Gauge>
        <span className="mt-5 block w-full text-center"><span className="block text-base font-medium">{band(score).label}</span><span className="block text-on-action-muted">{note}</span></span>
      </span>
    </button>
  );
}

import { duration } from '../lib/format';
import type { RepResponse } from '../lib/qc';
import { Donut } from './Meters';

const SPEED = [
  { label: 'في 5 دقايق', stroke: 'var(--color-mark)', dot: 'bg-mark' }, { label: '5 لـ 30 دقيقة', stroke: 'var(--color-mark-2)', dot: 'bg-mark-2' },
  { label: '30 لـ 60 دقيقة', stroke: 'var(--color-mark-3)', dot: 'bg-mark-3' }, { label: 'أكتر من ساعة', stroke: 'var(--color-mark-bad)', dot: 'bg-mark-bad' },
];

/** الوقت المعتاد لأول رد، ولو مفيش محادثات جديدة يبقى المعتاد لباقي الردود. */
export const typicalReply = (r: RepResponse | undefined) => r?.firstReply.medianSeconds ?? r?.repeatedReplies.medianSeconds ?? null;

export function SpeedDonut({ response }: { response: RepResponse | undefined }) {
  const typical = typicalReply(response);
  return (
    <Donut unit="رد" slices={SPEED.map((s, i) => ({ ...s, value: (response?.firstReply.buckets[i] ?? 0) + (response?.repeatedReplies.buckets[i] ?? 0) }))}>
      <span className="text-lg font-medium">{duration(typical)}</span>
      <span className="text-xs text-muted">{typical === null ? 'مفيش ردود' : 'المعتاد لأول رد'}</span>
    </Donut>
  );
}

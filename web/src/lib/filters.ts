import { useSearchParams } from 'react-router';
import { cairoDay, dayLong, dayShort, shiftDay } from './format';

export const PERIODS = [
  { key: 'today', label: 'النهارده', days: '1' },
  { key: 'yesterday', label: 'امبارح', days: 'yesterday' },
  { key: 'last48h', label: 'امبارح والنهارده', days: '2' },
  { key: 'last7days', label: 'آخر 7 أيام', days: '7' },
  { key: 'thisMonth', label: 'الشهر ده', days: 'month' },
] as const;

export function periodRange(key: string) {
  const today = cairoDay();
  if (key === 'yesterday') return { from: shiftDay(today, -1), to: shiftDay(today, -1) };
  if (key === 'last48h') return { from: shiftDay(today, -1), to: today };
  if (key === 'last7days') return { from: shiftDay(today, -6), to: today };
  if (key === 'thisMonth') return { from: `${today.slice(0, 8)}01`, to: today };
  return { from: today, to: today };
}

export function rangeLabel({ from, to }: { from: string; to: string }) {
  return from === to ? dayLong(from) : `من ${dayShort(from)} لـ ${dayShort(to)}`;
}

/** كل حالة الصفحة في الرابط: الفترة، السيلز، القايمة المفتوحة، والشات المفتوح. */
export function useFilters() {
  const [params, setParams] = useSearchParams();
  const period = PERIODS.find((p) => p.key === params.get('period')) ?? PERIODS[0];
  const update = (changes: Record<string, string | null>, replace = false) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [key, value] of Object.entries(changes)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      return next;
    }, { replace });
  return { period, rep: params.get('rep') ?? '', list: params.get('list'), chat: params.get('chat'), chatRep: params.get('chatRep'), msg: params.get('msg'), day: params.get('day'), show: params.get('show'), sort: params.get('sort'), q: params.get('q') ?? '', update };
}

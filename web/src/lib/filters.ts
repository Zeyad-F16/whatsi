import { useSearchParams } from 'react-router';
import { cairoDay, dayLong, dayShort, shiftDay } from './format';

export const PERIODS = [
  { key: 'today', label: 'النهارده', days: '1' },
  { key: 'yesterday', label: 'امبارح', days: 'yesterday' },
  { key: 'last48h', label: 'امبارح والنهارده', days: '2' },
  { key: 'last7days', label: 'آخر 7 أيام', days: '7' },
  { key: 'thisMonth', label: 'الشهر ده', days: 'month' },
] as const;

/** أطول فترة ينفع تتختار، زي السيرفر. */
export const MAX_RANGE_DAYS = 92;

/** فترة مختارة بالتاريخ في الرابط: period=2026-12-01_2026-12-15 */
export function customRange(key: string | null | undefined) {
  const match = /^(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})$/.exec(key ?? '');
  if (!match) return null;
  const real = (day: string) => !Number.isNaN(Date.parse(`${day}T12:00:00Z`)) && shiftDay(day, 0) === day;
  const [, a, b] = match;
  if (!real(a) || !real(b)) return null;
  const today = cairoDay();
  const from = a < b ? a : b;
  const to = (a < b ? b : a) > today ? today : (a < b ? b : a);
  return from > today ? null : { from, to };
}
export const rangeKey = (from: string, to: string) => `${from}_${to}`;
export const rangeDays = ({ from, to }: { from: string; to: string }) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86400000) + 1;

export function periodRange(key: string) {
  const custom = customRange(key);
  if (custom) return custom;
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

/** اسم قصير للزرار: «20 لـ 28 ديسمبر» أو «25 نوفمبر لـ 3 ديسمبر». */
export function rangeShort({ from, to }: { from: string; to: string }) {
  if (from === to) return dayShort(from);
  return from.slice(0, 7) === to.slice(0, 7) ? `${Number(from.slice(8))} لـ ${dayShort(to)}` : `${dayShort(from)} لـ ${dayShort(to)}`;
}

/** كل حالة الصفحة في الرابط: الفترة، السيلز، القايمة المفتوحة، والشات المفتوح. */
export function useFilters() {
  const [params, setParams] = useSearchParams();
  const custom = customRange(params.get('period'));
  const period: { key: string; label: string; days: string; custom?: true } = custom
    ? { key: rangeKey(custom.from, custom.to), label: rangeLabel(custom), days: rangeKey(custom.from, custom.to), custom: true }
    : PERIODS.find((p) => p.key === params.get('period')) ?? PERIODS[0];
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

import { count } from './format';
import type { Tone } from './qc';

export type Segment = { type: 'work' | 'slack' | 'quiet' | 'before' | 'after' | 'none'; fromMin: number; toMin: number; fromLabel: string; toLabel: string; minutes: number; msgs: number; students: number };
export type Outside = { kind: 'night' | 'before' | 'after' | 'offday'; kindLabel: string; fromMin: number; toMin: number; fromLabel: string; toLabel: string; minutes: number; msgs: number; students: number };
export type Hour = { hour: number; label: string; sales: number; waitingMin: number; cls: 'off' | 'future' | 'active' | 'neglect' | 'quiet' };
type Split = { workMin: number; slackMin: number; quietMin: number; beforeMin: number; afterMin: number; totalMin: number };
export type Day = {
  date: string; isWorkDay: boolean; isToday: boolean; absent: boolean; offline?: boolean; first: number | null; firstLabel: string; lastLabel: string; shiftFirstLabel: string; shiftLastLabel: string;
  lateMin: number; slackMin: number; earlyLeaveMin: number; earlyStartMin: number; overtimeMin: number; shiftWorkMin: number;
  tags: { kind: string }[]; hours: Hour[]; shiftTimeline: Segment[]; shiftSplit: Split; outsideSessions: Outside[];
  salesMsgs: number; customerMsgs: number; chats: number; medianReplyMin: number | null; unreplied: number;
};
export type AttendanceRep = {
  accountId: string; accountName: string; trackedFrom: string | null; days: Day[];
  schedule: { startLabel: string; endLabel: string; startMin: number; endMin: number; offDays: string[]; custom: boolean };
  totals: { workDays: number; daysWorked: number; absentDays: number; offlineDays?: number; bonusDays: number; bonusMin: number; overtimeDays: number; overtimeMin: number; lateDays: number; lateMin: number; slackDays: number; slackMin: number; earlyLeaveDays: number; earlyLeaveMin: number; shiftWorkMin: number; avgShiftFirst: string; avgShiftLast: string; shiftSplit: Split };
};
export type Attendance = { days: string[]; reps: AttendanceRep[]; policy: { graceMin: number; idleGapMin: number; extraMin: number; sessionGapMin: number } };

export const has = (day: Day, kind: string) => day.tags.some((t) => t.kind === kind);
export const isCut = (day: Day) => ['late', 'slack', 'absent'].some((kind) => has(day, kind));
/** أيام الشغل اللي ينفع نحكم عليها. اليوم اللي شيفته لسه مبدأش ملوش حكم. */
export const isJudged = (day: Day) => day.isWorkDay && !day.offline && !has(day, 'pending') && (day.shiftSplit.totalMin > 0 || day.absent);

/** الحكم على اليوم في كلمة. fill لون مربع اليوم في الرسم. */
export function dayState(day: Day): { label: string; tone: Tone; fill: string } {
  if (!day.isWorkDay) return day.first === null ? { label: 'إجازة', tone: 'neutral', fill: 'bg-track text-muted' } : { label: 'اشتغل في الإجازة', tone: 'good', fill: 'bg-mark-3 text-ink' };
  if (day.absent) return day.customerMsgs ? { label: 'مردش على حد', tone: 'danger', fill: 'border border-mark-bad bg-danger-soft text-danger' } : { label: 'غياب', tone: 'danger', fill: 'border border-mark-bad bg-danger-soft text-danger' };
  if (day.offline) return { label: 'واتسي مقفول', tone: 'warning', fill: 'border border-field bg-warning-soft text-warning' };
  if (!isJudged(day)) return { label: day.shiftSplit.totalMin ? 'لسه مبعتش' : 'لسه مبدأش', tone: 'neutral', fill: 'border border-field text-muted' };
  const [late, slack] = [has(day, 'late'), has(day, 'slack')];
  if (late || slack) return { label: late && slack ? 'تأخير وتكاسل' : late ? 'تأخير' : 'تكاسل', tone: 'danger', fill: 'bg-mark-bad text-on-action' };
  if (has(day, 'early_leave')) return { label: 'مشي بدري', tone: 'warning', fill: 'bg-mark-2 text-ink' };
  return { label: 'في ميعاده', tone: 'good', fill: 'bg-mark text-on-action' };
}

export const minutes = (n: number) => count(n, 'دقيقة', 'دقيقتين', 'دقايق').replace('دقيقة واحد', 'دقيقة');
export const daysCount = (n: number) => count(n, 'يوم', 'يومين', 'أيام');
/** المختصر للجداول والرسوم: 85 ← «1 س 25 د» */
export const brief = (n: number) => (n < 60 ? `${n} د` : `${Math.floor(n / 60)} س${n % 60 ? ` ${n % 60} د` : ''}`);
export const span = (x: { fromLabel: string; toLabel: string }) => (x.fromLabel === x.toLabel ? `الساعة ${x.fromLabel}` : `من ${x.fromLabel} لـ ${x.toLabel}`);
export const sent = (x: { msgs: number; students: number }) => `${count(x.msgs, 'رسالة', 'رسالتين', 'رسايل').replace('رسالة واحد', 'رسالة واحدة')}${x.students ? ` لـ ${count(x.students, 'طالب', 'طالبين', 'طلاب')}` : ''}`;
export const hourShort = (h: number) => `${h % 12 || 12} ${h % 24 < 12 ? 'ص' : 'م'}`;

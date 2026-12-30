const TZ = 'Africa/Cairo';

/** الـ API بيرجع أوقات بأرقام هندية. القاعدة عندنا أرقام إنجليزي في كل مكان. */
export function latin(text: string | null | undefined) {
  return String(text ?? '')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[\u200e\u200f]/g, '');
}

/** بيوحّد الحروف للبحث، زي السيرفر: «احمد» تلاقي «أحمد». */
export const norm = (text: string) => latin(text).toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');

/** مدة الفويس: 75 ← «1:15» */
export const length = (seconds: number) => `${Math.floor(Math.round(seconds) / 60)}:${String(Math.round(seconds) % 60).padStart(2, '0')}`;

/** «٠٥:٤١ م» ← «5:41 م» */
export const clock = (text: string | null | undefined) => latin(text).replace(/(^|\s)0(\d:)/, '$1$2');

export const num = (value: number) => value.toLocaleString('en-US');

const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
/** يوم القاهرة بصيغة 2026-12-29 */
export const cairoDay = (value: string | number | Date = Date.now()) => dayKey.format(new Date(value));

export function shiftDay(day: string, by: number) {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + by);
  return date.toISOString().slice(0, 10);
}

const noon = (day: string) => new Date(`${day}T12:00:00Z`);
const longDay = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });
const weekday = new Intl.DateTimeFormat('ar-EG', { timeZone: 'UTC', weekday: 'long' });
export const dayLong = (day: string) => longDay.format(noon(day));
const shortDay = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: 'UTC', day: 'numeric', month: 'long' });
export const dayShort = (day: string) => shortDay.format(noon(day));
export const dayName = (day: string) => weekday.format(noon(day));

const stampTime = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
export function when(value: string) {
  const day = cairoDay(value);
  return `${dayLabel(day)} ${stampTime.format(new Date(value))}`;
}

/** زي when بس بتاريخ ثابت، للورق المطبوع. */
export const stampFixed = (value: string) => `${dayShort(cairoDay(value))} ${stampTime.format(new Date(value))}`;

function dayLabel(day: string) {
  const today = cairoDay();
  if (day === today) return 'النهارده';
  if (day === shiftDay(today, -1)) return 'امبارح';
  return day.slice(0, 4) === today.slice(0, 4) ? dayShort(day) : `${dayShort(day)} ${day.slice(0, 4)}`;
}

/** «٢٨/١٢/٢٠٢٦، ٠٤:٤٢ م» اللي راجعة من الـ API ← «امبارح 4:42 م»، زي when. */
export function stamp(text: string) {
  const plain = latin(text);
  const [, d, m, y, time] = plain.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})[،,]?\s*(.*)$/) ?? [];
  return y ? `${dayLabel(`${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`)} ${clock(time)}` : clock(plain);
}

/** count(3, 'شات', 'شاتين', 'شاتات') ← «3 شاتات» */
export function count(n: number, one: string, two: string, few: string) {
  if (n === 1) return `${one} واحد`;
  if (n === 2) return two;
  return `${num(n)} ${n % 100 >= 3 && n % 100 <= 10 ? few : one}`;
}
export const chatsCount = (n: number) => count(n, 'شات', 'شاتين', 'شاتات');

export function duration(seconds: number | null | undefined) {
  if (seconds === null || seconds === undefined) return '—';
  if (seconds < 60) return 'أقل من دقيقة';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return count(minutes, 'دقيقة', 'دقيقتين', 'دقايق').replace('دقيقة واحد', 'دقيقة');
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return count(hours, 'ساعة', 'ساعتين', 'ساعات').replace('ساعة واحد', 'ساعة');
  return count(Math.floor(hours / 24), 'يوم', 'يومين', 'أيام').replace('يوم واحد', 'يوم');
}

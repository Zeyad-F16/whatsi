import { Plus } from 'lucide-react';
import { motion } from 'motion/react';
import { useState } from 'react';
import { Avatar, Box, Empty } from '../../components/Box';
import { Button } from '../../components/Button';
import { StripScale } from '../../components/DayStrip';
import { useFeedback } from '../../components/Feedback';
import { FormDrawer } from '../../components/FormDrawer';
import { EASE, useSeen } from '../../components/Motion';
import { TextField } from '../../components/TextField';
import { TimePicker, timeLabel } from '../../components/TimePicker';
import { brief, daysCount } from '../../lib/attendance';
import { api } from '../../lib/api';
import { num } from '../../lib/format';

export type Schedule = { enabled?: boolean; start?: string; end?: string; workDays?: number[] };
export type Account = { id: string; name: string; schedule?: Schedule | null };

// الأسبوع بيبدأ السبت. الأرقام زي ما السيرفر بيخزنها (الأحد = 0).
const WEEK = [[6, 'السبت'], [0, 'الأحد'], [1, 'الاثنين'], [2, 'الثلاثاء'], [3, 'الأربعاء'], [4, 'الخميس'], [5, 'الجمعة']] as const;
const DEFAULT = { enabled: true, start: '10:00', end: '19:00', workDays: [6, 0, 1, 2, 3, 4] };
const full = (s?: Schedule | null) => ({ enabled: s?.enabled !== false, start: s?.start || DEFAULT.start, end: s?.end || DEFAULT.end, workDays: s?.workDays?.length ? s.workDays.map(Number) : DEFAULT.workDays });
const toMin = (time: string) => { const [h, m] = time.split(':').map(Number); return h * 60 + m; };
const lengthOf = (start: string, end: string) => (toMin(end) - toMin(start) + 1440) % 1440;
const DAY = { from: 0, to: 1440 };

/** الشيفت على يوم كامل. اللي بيعدي نص الليل بيبان حتتين. */
function ShiftBar({ start, end, order }: { start: string; end: string; order: number }) {
  const seen = useSeen();
  const [from, to] = [toMin(start), toMin(end)];
  const parts = to > from ? [[from, to]] : [[from, 1440], [0, to]];
  return (
    <span aria-hidden="true" className="relative block h-7 overflow-hidden rounded-sm bg-track">
      <motion.span className="absolute inset-0" initial={{ clipPath: 'inset(0 0 0 100%)' }} animate={seen ? { clipPath: 'inset(0 0 0 0%)' } : undefined} transition={{ duration: 0.9, ease: EASE, delay: Math.min(order, 10) * 0.04 }}>
        {parts.map(([a, b]) => b > a && <span key={a} className="absolute inset-y-0 rounded-sm bg-mark" style={{ insetInlineStart: `${(a / 1440) * 100}%`, width: `${((b - a) / 1440) * 100}%` }} />)}
      </motion.span>
    </span>
  );
}

const grid = 'md:grid md:grid-cols-[minmax(0,1.1fr)_minmax(0,2fr)_auto] md:items-center md:gap-x-8';
export function RepsTab({ accounts, editing, onEdit }: { accounts: Account[]; editing: string | null; onEdit: (id: string) => void }) {
  return (
    <Box title={`السيلز (${num(accounts.length)})`} note="الحضور وسرعة الرد بيتحسبوا على المواعيد دي" action={<Button onClick={() => onEdit('new')}><Plus size={17} aria-hidden="true" />إضافة سيلز</Button>}>
      {!accounts.length ? <Empty>مفيش سيلز لسه. ضيف أول واحد، وبعدها اربط الواتساب بتاعه من برنامج واتسي.</Empty> : (
        <>
          <div className={`max-lg:hidden ${grid}`}><span /><StripScale range={DAY} /><span className="w-49" /></div>
          <ul className="-mx-3 md:mt-1">
            {accounts.map((a, i) => {
              const s = full(a.schedule);
              return (
                <li key={a.id}>
                  <button type="button" onClick={() => onEdit(a.id)} className={`w-full space-y-3 rounded-md px-3 py-3 text-start transition-colors hover:bg-subtle md:space-y-0 ${editing === a.id ? 'bg-subtle' : ''} ${grid}`}>
                    <span className="flex min-w-0 items-center gap-3"><Avatar name={a.name} className="size-10" /><span className="min-w-0"><span className="block truncate font-medium">{a.name}</span>
                      <span className="block text-xs text-muted">{!s.enabled ? 'من غير مواعيد محددة' : `من ${timeLabel(s.start)} لـ ${timeLabel(s.end)}${a.schedule ? '' : ' (افتراضي)'}`}</span></span></span>
                    {s.enabled ? <ShiftBar start={s.start} end={s.end} order={i} /> : <span aria-hidden="true" className="block h-7 rounded-sm bg-track" />}
                    <span className="flex gap-1">
                      <span className="sr-only">أيام الشغل: {s.enabled ? WEEK.filter(([d]) => s.workDays.includes(d)).map(([, name]) => name).join('، ') : 'كل الأيام'}</span>
                      {WEEK.map(([d, name]) => <span key={d} aria-hidden="true" title={name} className={`flex h-7 w-6 items-center justify-center rounded-sm text-xs ${!s.enabled || s.workDays.includes(d) ? 'bg-mark text-on-action' : 'bg-track text-muted'}`}>{name === 'الاثنين' ? 'ن' : name === 'الأحد' ? 'ح' : name === 'الأربعاء' ? 'ر' : name[2]}</span>)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </Box>
  );
}

export function RepForm({ account, onClose, onSaved }: { account: Account | null; onClose: () => void; onSaved: () => void }) {
  const { toast } = useFeedback();
  const [first] = useState(() => ({ name: account?.name ?? '', ...full(account?.schedule) }));
  const [form, setForm] = useState(first);
  const set = (changes: Partial<typeof form>) => setForm((f) => ({ ...f, ...changes }));
  const { enabled, start, end, workDays } = form;
  const off = WEEK.filter(([d]) => !workDays.includes(d)).map(([, name]) => name);
  const overnight = toMin(end) < toMin(start) && end !== '00:00';

  const save = async () => {
    if (!form.name.trim()) throw new Error('اكتب اسم السيلز.');
    if (enabled && start === end) throw new Error('نهاية الشيفت لازم تبقى غير بدايته.');
    if (enabled && !workDays.length) throw new Error('اختار يوم شغل واحد على الأقل.');
    // لو المواعيد مقفولة، القيم اللي ورا المفتاح لازم تفضل صالحة.
    const schedule = { enabled, start, end: start === end ? DEFAULT.end : end, workDays: workDays.length ? workDays : DEFAULT.workDays };
    await api(account ? `/accounts/${encodeURIComponent(account.id)}` : '/accounts/add', { method: account ? 'PUT' : 'POST', body: { name: form.name, schedule } });
    toast(account ? `اتحفظت بيانات ${form.name.trim()}.` : `${form.name.trim()} اتضاف. اقفل برنامج واتسي وافتحه، واربط الواتساب بتاعه عشان شاتاته توصل.`);
    onSaved();
  };

  return (
    <FormDrawer title={account ? `تعديل ${account.name}` : 'إضافة سيلز'} save={account ? 'حفظ التعديلات' : 'إضافة السيلز'} dirty={JSON.stringify(form) !== JSON.stringify(first)} onSave={save} onClose={onClose}>
      <TextField label="الاسم" placeholder="اسم السيلز" autoFocus={!account} maxLength={60} value={form.name} onChange={(e) => set({ name: e.target.value })} />
      <div className="flex items-center justify-between gap-4">
        <div><p id="has-hours" className="font-medium">ليه مواعيد محددة</p><p className="text-xs text-muted">{enabled ? 'سرعة الرد بتتحسب جوه المواعيد بس.' : 'سرعة الرد هتتحسب طول اليوم، والحضور من 10:00 ص لـ 7:00 م.'}</p></div>
        <button type="button" role="switch" aria-checked={enabled} aria-labelledby="has-hours" onClick={() => set({ enabled: !enabled })} className={`relative flex h-7 w-12 shrink-0 pointer-coarse:after:absolute pointer-coarse:after:-inset-2 items-center rounded-full p-1 transition-colors ${enabled ? 'justify-end bg-action' : 'justify-start bg-mark-2'}`}><motion.span layout transition={{ duration: 0.15 }} className="size-5 rounded-full bg-surface" /></button>
      </div>
      {enabled && (
        <>
          <div className="grid grid-cols-2 gap-4"><TimePicker label="بيبدأ" value={start} onChange={(v) => set({ start: v })} /><TimePicker label="بيخلص" value={end} onChange={(v) => set({ end: v })} /></div>
          <fieldset>
            <legend className="mb-2 font-medium">أيام الشغل</legend>
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
              {WEEK.map(([d, name]) => {
                const on = workDays.includes(d);
                return <button key={d} type="button" aria-pressed={on} onClick={() => set({ workDays: WEEK.map(([x]) => x).filter((x) => (x === d ? !on : workDays.includes(x))) })} className={`h-11 rounded-md transition-colors ${on ? 'bg-action font-medium text-on-action hover:bg-action-strong' : 'bg-subtle text-muted hover:bg-track'}`}>{name}</button>;
              })}
            </div>
          </fieldset>
          {start !== end && workDays.length > 0 && <p className="text-muted">{brief(lengthOf(start, end))} في اليوم، {daysCount(workDays.length)} في الأسبوع، {off.length ? `إجازة ${off.join(' و')}` : 'من غير إجازة'}.{overnight && ' الشيفت بيخلص تاني يوم.'}</p>}
        </>
      )}
    </FormDrawer>
  );
}

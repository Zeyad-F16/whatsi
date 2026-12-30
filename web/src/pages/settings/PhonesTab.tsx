import { X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useState, type FormEvent } from 'react';
import { Box, Empty } from '../../components/Box';
import { Button, IconButton } from '../../components/Button';
import { useFeedback } from '../../components/Feedback';
import { FormError } from '../../components/FormDrawer';
import { GLIDE } from '../../components/Motion';
import { TextField } from '../../components/TextField';
import { api } from '../../lib/api';
import { count, latin, num } from '../../lib/format';

/** نفس الرقم بكل أشكاله (01، +20، 0020) ← آخر 10 أرقام، زي السيرفر. */
const keyOf = (entry: string) => (entry.includes('@') ? entry.toLowerCase() : latin(entry).replace(/\D/g, '').slice(-10));
const isId = (entry: string) => /^\d{6,}@(lid|c\.us|s\.whatsapp\.net)$/i.test(entry);
const isPhone = (entry: string) => /^\+?[\d\s().-]+$/.test(entry) && /^\d{10,15}$/.test(entry.replace(/\D/g, ''));

export function PhonesTab({ phones, onSaved }: { phones: string[]; onSaved: () => void }) {
  const { toast } = useFeedback();
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const store = async (list: string[], done: string) => {
    setBusy(true);
    try { await api('/settings', { method: 'POST', body: { excludedPhones: list } }); toast(done); onSaved(); return true; }
    catch (err) { toast((err as Error).message, true); return false; }
    finally { setBusy(false); }
  };
  const add = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    const entries = latin(text).split(/[\n,،;]+/).map((x) => x.trim()).filter(Boolean);
    if (!entries.length) return setError('اكتب رقم الأول.');
    const wrong = entries.find((x) => !isPhone(x) && !isId(x));
    if (wrong) return setError(`«${wrong}» مش رقم صحيح. اكتبه زي 01012345678.`);
    const known = new Set(phones.map(keyOf));
    const fresh = [...new Map(entries.map((x) => [keyOf(x), x])).entries()].filter(([key]) => !known.has(key)).map(([, x]) => x);
    if (!fresh.length) return setError('الرقم ده موجود في القايمة.');
    if (await store([...phones, ...fresh], `${fresh.length === 1 ? 'الرقم اتضاف' : `${count(fresh.length, 'رقم', 'رقمين', 'أرقام')} اتضافوا`}. الشات مش هيظهر في أي تقرير.`)) setText('');
  };

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
      <Box title="استبعاد رقم" note="للمدير والفريق: شاتاتهم مش بتتقيّم ومش بتظهر في التقارير">
        <form onSubmit={add} noValidate className="space-y-4">
          <TextField label="الرقم" placeholder="01012345678" dir="ltr" inputMode="tel" value={text} onChange={(e) => { setText(e.target.value); setError(''); }}
            onPaste={(e) => { const pasted = e.clipboardData.getData('text'); if (/\n/.test(pasted)) { e.preventDefault(); setText([text, ...pasted.split(/\r?\n/)].map((x) => x.trim()).filter(Boolean).join(', ')); } }} />
          <p className="text-xs text-muted">لأكتر من رقم، افصل بينهم بفاصلة. ولو رقم الشات مش ظاهر، اكتب المعرّف بتاعه اللي آخره <bdi dir="ltr">@lid</bdi>.</p>
          {error && <FormError>{error}</FormError>}
          <Button type="submit" disabled={busy} className="h-12 w-full text-base">استبعاد الرقم</Button>
        </form>
      </Box>
      <Box title={`المستبعدين (${num(phones.length)})`} order={1}>
        {!phones.length ? <Empty>مفيش أرقام مستبعدة. لو المدير أو حد من الفريق بيكلم السيلز على الواتساب، ضيف رقمه هنا.</Empty> : (
          <ul className="grid gap-x-8 sm:grid-cols-2 xl:grid-cols-3">
            <AnimatePresence initial={false}>
              {phones.map((p) => (
                <motion.li key={p} layout="position" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ ...GLIDE, opacity: { duration: 0.15 } }} className="flex items-center justify-between gap-3 border-b border-line py-2">
                  <bdi dir="ltr" className="truncate tabular-nums">{p}</bdi>
                  <IconButton label={`إرجاع ${p} للتقارير`} disabled={busy} onClick={() => void store(phones.filter((x) => x !== p), 'الرقم اتشال من القايمة، وشاتاته هترجع تظهر.')}><X size={17} /></IconButton>
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
        )}
      </Box>
    </div>
  );
}

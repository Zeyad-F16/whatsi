import { useId, useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { humanize } from '../lib/labels';
import { Button } from './Button';
import { useFeedback } from './Feedback';
import { FormError } from './FormDrawer';

/** «التقييم ده غلط»: التقييم بيطلع من المتوسط، وواتسي بيراجع الشات تاني بملاحظة المدير. */
export function DisputeReview({ chatId, accountId, disputed, note, by, onSent }: { chatId: string; accountId: string; disputed: boolean; note: string; by: string; onSent: () => void }) {
  const { toast } = useFeedback();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (disputed) {
    return (
      <div role="status" className="mt-6 rounded-md bg-warning-soft px-4 py-3 text-warning">
        <p className="font-medium">واتسي بيراجع التقييم ده تاني</p>
        <p>مش محسوب في المتوسط لحد ما يخلص.{note && ` ملاحظة ${by || 'المدير'}: «${humanize(note)}»`}</p>
      </div>
    );
  }
  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return setError('اكتب إيه الغلط عشان واتسي ياخد باله منه.');
    setBusy(true);
    setError('');
    try {
      await api('/qc-dispute', { method: 'POST', body: { chatId, accountId, note: text.trim() } });
      toast('الملاحظة وصلت. واتسي بيراجع التقييم تاني.');
      setOpen(false);
      setText('');
      onSent();
    } catch (err) { setError((err as Error).message); }
    setBusy(false);
  };
  if (!open) return <Button variant="secondary" className="mt-6" onClick={() => setOpen(true)}>التقييم ده غلط</Button>;
  return (
    <form onSubmit={send} noValidate className="mt-6 space-y-3">
      <label htmlFor={id} className="block font-medium">إيه الغلط في التقييم؟</label>
      <textarea id={id} autoFocus rows={3} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} placeholder="مثلًا: السيلز رد على السؤال في فويس"
        className="block w-full rounded-md border border-field bg-surface px-4 py-3 text-base transition-colors hover:border-mark-3 focus:border-action focus:ring-3 focus:ring-action/10 focus:outline-none" />
      <p className="text-xs text-muted">واتسي هيراجع الشات تاني بملاحظتك، وده ليه تكلفة تقييم شات واحد.</p>
      {error && <FormError>{error}</FormError>}
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>{busy ? 'جاري الإرسال' : 'إعادة التقييم'}</Button>
        <Button variant="ghost" disabled={busy} onClick={() => { setOpen(false); setError(''); }}>إلغاء</Button>
      </div>
    </form>
  );
}

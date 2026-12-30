import { AlertCircle } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Button } from './Button';
import { Drawer } from './Drawer';
import { useFeedback } from './Feedback';

export const FormError = ({ children }: { children: ReactNode }) => <p role="alert" className="flex items-center gap-2.5 rounded-md bg-danger-soft px-4 py-3 text-danger"><AlertCircle size={18} className="shrink-0" aria-hidden="true" />{children}</p>;

/** فورم في لوحة جانبية. القفل قبل الحفظ بيسأل الأول. onSave بترمي خطأ برسالة مفهومة لو مينفعش يتحفظ. */
export function FormDrawer({ title, save, dirty, onSave, onClose, footer, children }: { title: string; save: string; dirty: boolean; onSave: () => Promise<void>; onClose: () => void; footer?: ReactNode; children: ReactNode }) {
  const { ask } = useFeedback();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const leave = async () => {
    if (busy) return;
    if (!dirty || (await ask({ title: 'تقفل من غير حفظ؟', text: 'التعديلات اللي عملتها مش هتتحفظ.', confirm: 'قفل من غير حفظ' }))) onClose();
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try { await onSave(); } catch (err) { setError((err as Error).message); setBusy(false); }
  };
  return (
    <Drawer title={title} onClose={() => void leave()}>
      <form onSubmit={submit} noValidate className="space-y-7 px-6 pt-2 pb-4">
        {children}
        {error && <FormError>{error}</FormError>}
        <div className="flex flex-wrap items-center justify-between gap-3"><Button type="submit" disabled={busy} className="h-12 px-6 text-base">{busy ? 'جاري الحفظ' : save}</Button>{footer}</div>
      </form>
    </Drawer>
  );
}

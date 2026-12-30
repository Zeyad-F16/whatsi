import { AlertCircle, Eye, EyeOff } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Button, IconButton } from '../components/Button';
import { TextField } from '../components/TextField';
import { useAuth } from '../lib/auth';

const asset = (name: string) => `${import.meta.env.BASE_URL}${name}`;

export function Login() {
  const { login } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(false);
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await login(username, password, remember);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-dvh bg-page p-3 lg:grid-cols-2">
      <main className="flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-sm">
          <img src={asset('whatsi-mark.png')} alt="واتسي" className="mx-auto h-12 w-auto" />
          <h1 className="mt-6 text-center text-xl font-medium">أهلًا بيك في واتسي</h1>
          <p className="mt-1 text-center text-base text-muted">سجّل دخولك عشان تتابع شاتات السيلز</p>

          <form onSubmit={submit} className="mt-8 space-y-5">
            <TextField label="اسم المستخدم" placeholder="اكتب اسم المستخدم" autoComplete="username" autoFocus required value={username} onChange={(e) => setUsername(e.target.value)} />
            <TextField label="كلمة السر" placeholder="اكتب كلمة السر" type={visible ? 'text' : 'password'} autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)}
              action={<IconButton label={visible ? 'إخفاء كلمة السر' : 'إظهار كلمة السر'} onClick={() => setVisible((v) => !v)}>{visible ? <EyeOff size={18} /> : <Eye size={18} />}</IconButton>} />
            <label className="flex w-fit cursor-pointer items-center gap-2.5">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="size-4.5 cursor-pointer accent-action" />
              افتكرني على الجهاز ده
            </label>
            {error && <p role="alert" className="flex items-center gap-2.5 rounded-md bg-danger-soft px-4 py-3 text-danger"><AlertCircle size={18} className="shrink-0" aria-hidden="true" />{error}</p>}
            <Button type="submit" disabled={busy} className="h-12 w-full text-base">{busy ? 'جاري الدخول' : 'دخول'}</Button>
          </form>
          <p className="mt-6 text-center text-muted">نسيت كلمة السر؟ اطلب من الإدارة تغيرها لك.</p>
        </div>
      </main>
      <div aria-hidden="true" className="relative hidden overflow-hidden rounded-xl bg-ink lg:block">
        <img src={asset('whatsi-mark-large.png')} alt="" className="absolute inset-0 m-auto w-1/2 max-w-md invert" />
      </div>
    </div>
  );
}

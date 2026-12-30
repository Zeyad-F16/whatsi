import { CheckCircle2, Download } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Box, LoadError, Loading } from '../../components/Box';
import { Button } from '../../components/Button';
import { useFeedback } from '../../components/Feedback';
import { FormError } from '../../components/FormDrawer';
import { Num, Segmented } from '../../components/Motion';
import { api, download } from '../../lib/api';
import { cairoDay, chatsCount, when } from '../../lib/format';
import { useApi } from '../../lib/useApi';

function Connection() {
  const [state, setState] = useState<{ busy: boolean; ok?: boolean; error?: string }>({ busy: false });
  const check = async () => {
    setState({ busy: true });
    try { await api('/test-connection'); setState({ busy: false, ok: true }); } catch (err) { setState({ busy: false, error: (err as Error).message }); }
  };
  return (
    <Box title="اتصال واتسي" note="لو التقييمات واقفة، اتأكد إن واتسي شغال">
      <div className="mb-5 flex-1" aria-live="polite">
        {state.error ? <FormError>{state.error}</FormError> : state.ok ? <p className="flex items-center gap-2.5 rounded-md bg-success-soft px-4 py-3 text-success"><CheckCircle2 size={18} className="shrink-0" aria-hidden="true" />واتسي متصل وبيقيّم الشاتات.</p> : <p className="text-muted">الفحص بيبعت رسالة تجربة صغيرة، وبياخد كام ثانية.</p>}
      </div>
      <Button variant="secondary" className="h-12 w-full" disabled={state.busy} onClick={() => void check()}>{state.busy ? 'جاري الفحص' : 'فحص الاتصال'}</Button>
    </Box>
  );
}

const RANGES = [{ value: '7', label: 'آخر 7 أيام' }, { value: '30', label: 'آخر 30 يوم' }, { value: 'all', label: 'كل حاجة' }] as const;
function Export() {
  const { toast } = useFeedback();
  const [range, setRange] = useState<(typeof RANGES)[number]['value']>('30');
  const [busy, setBusy] = useState('');
  const save = async (kind: 'messages' | 'qc', name: string) => {
    setBusy(kind);
    try { await download(`/export/${kind}${range === 'all' ? '' : `?days=${range}`}`, `${name} ${cairoDay()}.csv`); toast('الملف نزل على جهازك.'); } catch (err) { toast((err as Error).message, true); }
    setBusy('');
  };
  return (
    <Box title="تنزيل البيانات" note="ملفات بتتفتح في Excel" order={1}>
      <Segmented label="الفترة" value={range} options={RANGES} onChange={setRange} className="mb-5 flex w-fit max-w-full overflow-x-auto bg-subtle" />
      <ul className="flex flex-1 flex-col justify-end gap-3">
        {([['messages', 'رسايل واتسي', 'الرسايل والفويسات', 'كل رسالة وفويس متفرّغ، بالسيلز والطالب والوقت'], ['qc', 'تقييمات واتسي', 'تقييمات الشاتات', 'الدرجة والمخالفات والأسئلة والخطوة الجاية لكل شات']] as const).map(([kind, file, title, hint]) => (
          <li key={kind} className="flex items-center justify-between gap-4">
            <div><p className="font-medium">{title}</p><p className="text-xs text-muted">{hint}</p></div>
            <Button variant="secondary" aria-label={`تنزيل ${title}`} disabled={!!busy} onClick={() => void save(kind, file)}><Download size={17} aria-hidden="true" />{busy === kind ? 'جاري التنزيل' : 'تنزيل'}</Button>
          </li>
        ))}
      </ul>
    </Box>
  );
}

type Backfill = { pending: number; state: { running: boolean; updated?: number; errors?: number; error?: string; finishedAt?: string } };
function OldChats() {
  const { toast, ask } = useFeedback();
  const [tick, setTick] = useState(0);
  const { data, error, retry } = useApi<Backfill>('/qc-backfill', tick);
  const running = !!data?.state.running;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setTick((n) => n + 1), 4000);
    return () => clearInterval(timer);
  }, [running]);
  const start = async () => {
    if (!data || !(await ask({ title: `تقييم ${chatsCount(data.pending)}؟`, text: 'واتسي هيراجع كل الشاتات اللي من غير تقييم في آخر سنة. ده ليه تكلفة على كل شات، ومينفعش يقف في النص.', confirm: 'تقييم الشاتات' }))) return;
    try { await api('/qc-backfill', { method: 'POST', body: { days: 365 } }); setTick((n) => n + 1); } catch (err) { toast((err as Error).message, true); }
  };
  const state = data?.state;
  const done = state?.updated ?? 0;
  return (
    <Box title="تقييم الشاتات القديمة" note="الشاتات اللي من غير تقييم في آخر سنة" order={2}>
      {!data ? (error ? <LoadError message={error} onRetry={retry} /> : <Loading text="جاري التحميل" />) : (
        <>
          <p className="text-2xl font-medium"><Num value={data.pending} /></p>
          <p aria-live="polite" className="mt-1 mb-5 flex-1 text-muted">
            {running ? `واتسي بيراجعهم دلوقتي، وخلّص ${chatsCount(done)}. تقدر تقفل الصفحة وهو هيكمل.`
              : state?.finishedAt ? `آخر مرة ${when(state.finishedAt)}: ${done ? `واتسي قيّم ${chatsCount(done)}` : 'مفيش شات اتقيّم'}${state.error || state.errors ? '، ووقف قبل ما يخلص. جرّب تاني بعد شوية.' : '.'}`
                : data.pending ? 'شات مستني تقييم.' : 'كل الشاتات متقيّمة.'}
          </p>
          <Button variant="secondary" className="h-12 w-full" disabled={running || !data.pending} onClick={() => void start()}>{running ? 'جاري التقييم' : 'تقييم الشاتات القديمة'}</Button>
        </>
      )}
    </Box>
  );
}

export const DataTab = () => <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-2 xl:grid-cols-3"><Connection /><Export /><OldChats /></div>;

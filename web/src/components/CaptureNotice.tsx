import { Unplug } from 'lucide-react';
import { useEffect, useState } from 'react';
import { duration } from '../lib/format';
import { useApi } from '../lib/useApi';

type Capture = { accountId: string; accountName: string; minutesAgo: number | null; alert: boolean };

/** بيظهر بس لو واتساب سيلز فصل في مواعيد شغله. */
export function CaptureNotice() {
  const [tick, setTick] = useState(0);
  const { data } = useApi<{ accounts: Capture[] }>('/capture-status', tick);
  useEffect(() => {
    const timer = window.setInterval(() => { if (!document.hidden) setTick((n) => n + 1); }, 120_000);
    return () => window.clearInterval(timer);
  }, []);
  const down = data?.accounts.filter((a) => a.alert) ?? [];
  if (!down.length) return null;
  return (
    <div role="status" className="mb-4 flex gap-3 rounded-lg bg-warning-soft px-4 py-3 text-warning">
      <Unplug size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
      <div>
        <p className="font-medium">{down.length === 1 ? `واتساب ${down[0].accountName} مش متصل` : `واتساب مش متصل عند ${down.length} من السيلز`}</p>
        <p>{down.length === 1 ? (down[0].minutesAgo === null ? 'مفيش اتصال متسجل قبل كده.' : `فصل من ${duration(down[0].minutesAgo * 60)}.`) : `${down.map((a) => `${a.accountName}${a.minutesAgo === null ? '' : ` من ${duration(a.minutesAgo * 60)}`}`).join('، ')}.`} الرسايل الجديدة مش بتوصل لواتسي. افتح البرنامج على السيرفر واتأكد إن واتساب شغال، واللي فات هيتسحب لما يرجع.</p>
      </div>
    </div>
  );
}

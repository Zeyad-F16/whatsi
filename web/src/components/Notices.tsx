import { WifiOff } from 'lucide-react';
import { useState } from 'react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { chatsCount } from '../lib/format';
import { Button } from './Button';
import { useFeedback } from './Feedback';

export const OfflineNotice = () => (
  <p role="status" className="mt-4 flex items-center gap-3 rounded-lg bg-warning-soft px-4 py-3 text-warning"><WifiOff size={18} className="shrink-0" aria-hidden="true" />الاتصال بالسيرفر وقع. الأرقام دي من آخر تحديث، وهتتجدد لوحدها لما يرجع.</p>
);

/** query هي نفس فلاتر الصفحة. النداء من غير refresh=0 هو اللي بيبدأ التقييم، وليه تكلفة. */
export function PendingNotice({ pending, query }: { pending: number; query: string }) {
  const { user } = useAuth();
  const { toast, ask } = useFeedback();
  const [evaluating, setEvaluating] = useState(false);
  if (!pending) return null;
  const evaluate = async () => {
    if (!(await ask({ title: 'تقييم الشاتات دلوقتي؟', text: 'واتسي هيراجع الشاتات اللي لسه من غير تقييم، وده ليه تكلفة على كل شات.', confirm: 'تقييم الشاتات' }))) return;
    setEvaluating(true);
    try {
      await api(`/qc-chats?${query}`);
      toast('واتسي بدأ يقيّم الشاتات. الأرقام هتتحدث لوحدها.');
    } catch (err) {
      toast((err as Error).message, true);
      setEvaluating(false);
    }
  };
  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-surface px-5 py-3 shadow-card">
      <p>{chatsCount(pending)} لسه من غير تقييم أو اتغيروا بعده.</p>
      {user?.isBoardMember && <Button variant="secondary" className="h-9" disabled={evaluating} onClick={() => void evaluate()}>{evaluating ? 'جاري التقييم' : 'تقييم الشاتات'}</Button>}
    </div>
  );
}

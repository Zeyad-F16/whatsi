import { RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { api } from '../lib/api';
import { stamp } from '../lib/format';
import { useFeedback } from './Feedback';

export type SyncState = { status: 'pending' | 'running' | 'done' | 'error'; result?: { complete?: boolean } | null; doneAt?: string } | null;

/** مراجعة الشات مع واتساب: بيقول الشات كامل ولا لأ، وبيطلب سحبه من أوله. */
export function ChatSync({ chatId, accountId, sync, onAsked }: { chatId: string; accountId: string; sync: SyncState; onAsked: () => void }) {
  const { toast } = useFeedback();
  const [busy, setBusy] = useState(false);
  const waiting = sync?.status === 'pending' || sync?.status === 'running';
  const ask = async () => {
    setBusy(true);
    try { await api('/chat-sync', { method: 'POST', body: { chatId, accountId } }); onAsked(); } catch (err) { toast((err as Error).message, true); }
    setBusy(false);
  };
  const text = waiting ? 'واتسي بيراجع الشات مع واتساب. لو فيه رسايل ناقصة هتظهر لوحدها.'
    : !sync ? 'الشات ده لسه متراجعش مع واتساب.'
      : sync.status === 'error' ? 'الشات متراجعش مع واتساب. اتأكد إن واتساب السيلز متصل وجرّب تاني.'
        : `اتراجع مع واتساب ${sync.doneAt ? stamp(sync.doneAt) : ''}${sync.result?.complete ? '، وكامل من أول رسالة.' : '. الرسايل الأقدم من كده مش موجودة على واتساب السيلز.'}`;
  return (
    <div className="flex flex-wrap items-center justify-center gap-x-2 text-center text-xs text-muted">
      <p role="status">{text}</p>
      {!waiting && <button type="button" disabled={busy} onClick={() => void ask()} className="inline-flex h-8 items-center gap-1.5 rounded-full px-2 font-medium text-ink transition-colors hover:bg-subtle disabled:opacity-60 pointer-coarse:h-11"><RefreshCw size={14} aria-hidden="true" />سحب الشات من واتساب</button>}
    </div>
  );
}

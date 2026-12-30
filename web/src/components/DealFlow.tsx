import { motion } from 'motion/react';
import { useState } from 'react';
import { DEALS } from '../lib/labels';
import type { Chat } from '../lib/qc';
import { EASE, Num, useSeen } from './Motion';

export const DEAL_SHADES = ['bg-mark', 'bg-mark/75', 'bg-mark/55', 'bg-mark/40', 'bg-mark/25', 'bg-mark/12'];
export const dealCounts = (chats: Chat[]) => DEALS.map((d) => chats.filter((c) => c.qc.deal?.status === d.key).length);

/** نصيب كل حالة من الصفقات في شريط واحد. active بيبرز حالة ويبهّت الباقي. */
export function DealBar({ counts, active = null, className = 'h-10 rounded-md', onHover }: { counts: number[]; active?: string | null; className?: string; onHover?: (key: string | null) => void }) {
  const seen = useSeen();
  return (
    <span aria-hidden="true" className={`flex gap-1 overflow-hidden bg-track ${className}`}>
      {DEALS.map((d, i) => counts[i] > 0 && (
        <motion.span key={d.key} onPointerEnter={() => onHover?.(d.key)} onPointerLeave={() => onHover?.(null)} className={`rounded-sm ${DEAL_SHADES[i]}`} initial={{ flexGrow: 0, opacity: 1 }}
          animate={{ flexGrow: seen ? counts[i] : 0, opacity: active === null || active === d.key ? 1 : 0.35 }} transition={{ duration: 0.9, ease: EASE, opacity: { duration: 0.15 } }} />
      ))}
    </span>
  );
}

/** الحالات الستة. من غير selected كل حالة بتفتح صفقاتها، ومعاه بتبقى فلتر. */
export function DealFlow({ chats, selected, hints = false, onPick }: { chats: Chat[]; selected?: string | null; hints?: boolean; onPick: (key: string) => void }) {
  const [hover, setHover] = useState<string | null>(null);
  const counts = dealCounts(chats);
  const active = hover ?? selected ?? null;
  return (
    <>
      <DealBar counts={counts} active={active} onHover={setHover} />
      <ul className={`-mx-3 mt-3 grid grid-cols-2 gap-1 sm:grid-cols-3 ${hints ? 'flex-1' : 'xl:grid-cols-6'}`}>
        {DEALS.map((d, i) => (
          <li key={d.key}>
            <button type="button" disabled={!counts[i] && selected !== d.key} aria-pressed={selected === undefined ? undefined : selected === d.key} onClick={() => onPick(d.key)} onPointerEnter={() => setHover(d.key)} onPointerLeave={() => setHover(null)}
              className={`h-full w-full rounded-md px-3 py-3 text-start transition-colors duration-150 ${selected === d.key ? 'bg-track' : hover === d.key && counts[i] ? 'bg-subtle' : ''}`}>
              <span className="block text-lg font-medium"><Num value={counts[i]} /></span>
              <span className={`flex items-center gap-2 ${hints ? '' : 'text-muted'}`}><span className={`size-2 shrink-0 rounded-full ${DEAL_SHADES[i]}`} />{d.title}</span>
              {hints && <span className="mt-0.5 block text-xs text-muted">{d.hint}</span>}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

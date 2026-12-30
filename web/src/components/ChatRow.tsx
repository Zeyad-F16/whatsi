import { motion } from 'motion/react';
import { useState } from 'react';
import { chatsCount, num, when } from '../lib/format';
import { VIOLATIONS } from '../lib/labels';
import { isScorable, type Chat } from '../lib/qc';
import { Button } from './Button';
import { Empty } from './Box';
import { ScoreRing } from './Meters';
import { EASE, GLIDE } from './Motion';

const PAGE = 50;
const scoreOf = (c: Chat) => (isScorable(c) ? c.score! : 101);
export const sortChats = (chats: Chat[], newest = false) =>
  [...chats].sort((a, b) => (newest ? 0 : scoreOf(a) - scoreOf(b)) || Date.parse(b.lastAt) - Date.parse(a.lastAt));

function ChatRow({ chat, index, active, onOpen }: { chat: Chat; index: number; active: boolean; onOpen: () => void }) {
  const score = isScorable(chat) ? chat.score : null;
  const codes = [...new Set((chat.qc.violations ?? []).map((v) => v.code))];
  return (
    <motion.li initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, ease: EASE, delay: Math.min(index, 12) * 0.02 }}>
      <button type="button" onClick={onOpen} aria-current={active || undefined} className="group relative flex w-full items-center gap-3 rounded-md px-3 py-3 text-start">
        {active ? <motion.span layoutId="open-chat" transition={GLIDE} className="absolute inset-0 rounded-md bg-track" /> : <span className="absolute inset-0 rounded-md transition-colors duration-150 group-hover:bg-subtle" />}
        <span className="relative"><ScoreRing score={score} /></span>
        <span className="relative min-w-0 flex-1">
          <span className="flex items-baseline gap-2"><bdi className="min-w-0 flex-1 truncate font-medium">{chat.customer || chat.customerPhone || 'رقم غير معروف'}</bdi><span className="shrink-0 text-xs text-muted">{when(chat.lastAt)}</span></span>
          <span className="block truncate text-muted">{chat.accountName}، {codes.length ? codes.map((c) => VIOLATIONS[c] ?? 'مخالفة').join('، ') : score === null ? 'الكلام مش كفاية للحكم' : 'مفيش مخالفات'}</span>
        </span>
      </button>
    </motion.li>
  );
}

/** chats مترتبة جاهزة. بنعرض 50 في المرة عشان الشهر ممكن يبقى فيه مئات. */
export function ChatRows({ chats, activeId, onOpen }: { chats: Chat[]; activeId?: string | null; onOpen: (chat: Chat) => void }) {
  const [limit, setLimit] = useState(PAGE);
  const shown = Math.max(limit, chats.findIndex((c) => c.chatId === activeId) + 1);
  return (
    <>
      <ul className="space-y-0.5">{chats.slice(0, shown).map((c, i) => <ChatRow key={`${c.chatId}-${c.accountId}`} chat={c} index={i % PAGE} active={c.chatId === activeId} onOpen={() => onOpen(c)} />)}</ul>
      {chats.length > shown && <Button variant="ghost" className="mt-2 w-full text-muted" onClick={() => setLimit(shown + PAGE)}>عرض {num(Math.min(PAGE, chats.length - shown))} كمان</Button>}
    </>
  );
}

export function ChatList({ chats, onOpen }: { chats: Chat[]; onOpen: (chat: Chat) => void }) {
  if (!chats.length) return <Empty>مفيش شاتات هنا في الفترة دي. جرّب فترة أطول.</Empty>;
  return (
    <div className="px-3">
      <p className="px-3 pb-2 text-muted">{chatsCount(chats.length)}، الأقل تقييم الأول</p>
      <ChatRows chats={sortChats(chats)} onOpen={onOpen} />
    </div>
  );
}

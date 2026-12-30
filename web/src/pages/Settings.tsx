import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, type ReactNode } from 'react';
import { Box, LoadError, Loading } from '../components/Box';
import { Segmented } from '../components/Motion';
import { useAuth } from '../lib/auth';
import { useFilters } from '../lib/filters';
import { useApi } from '../lib/useApi';
import { CostTab } from './settings/CostTab';
import { DataTab } from './settings/DataTab';
import { PhonesTab } from './settings/PhonesTab';
import { RepForm, RepsTab, type Account } from './settings/RepsTab';
import { UserForm, UsersTab, type SystemUser } from './settings/UsersTab';

const TABS = [{ value: 'reps', label: 'السيلز' }, { value: 'users', label: 'المستخدمين' }, { value: 'phones', label: 'الأرقام المستبعدة' }, { value: 'data', label: 'البيانات والاتصال' }, { value: 'cost', label: 'التكلفة والدقة' }] as const;

export function Settings() {
  const { user } = useAuth();
  const { list, show, update } = useFilters();
  const board = !!user?.isBoardMember;
  const tab = TABS.find((t) => t.value === list)?.value ?? 'reps';
  const accounts = useApi<{ accounts: Account[] }>(board ? '/accounts' : null);
  const users = useApi<{ users: SystemUser[] }>(board ? '/users' : null);
  const settings = useApi<{ settings: { excludedPhones?: string[] } }>(board ? '/settings' : null);

  if (!board) return <Box title="الإعدادات لمجلس الإدارة بس"><p className="text-muted">لو محتاج تغير مواعيد أو مستخدم، اطلب من حد من مجلس الإدارة.</p></Box>;

  const edit = (id: string | null) => update({ show: id });
  const close = () => edit(null);
  const reps = accounts.data?.accounts;
  const rep = reps?.find((a) => a.id === show);
  const member = users.data?.users.find((u) => String(u.id) === show);
  const wait = (part: { error: string; retry: () => void }, title: string): ReactNode => <Box title={title}>{part.error ? <LoadError message={part.error} onRetry={part.retry} /> : <Loading text="جاري التحميل" className="min-h-80" />}</Box>;

  return (
    <>
      <h1 className="text-xl font-medium">الإعدادات</h1>
      <Tabs value={tab} onChange={(key) => update({ list: key === 'reps' ? null : key, show: null })} />
      <motion.div key={tab} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.15 }} className="mt-4">
        {tab === 'reps' ? (reps ? <RepsTab accounts={reps} editing={show} onEdit={edit} /> : wait(accounts, 'السيلز'))
          : tab === 'users' ? (users.data && reps ? <UsersTab users={users.data.users} accounts={reps} onEdit={edit} /> : wait(users.error ? users : accounts, 'المستخدمين'))
            : tab === 'phones' ? (settings.data ? <PhonesTab phones={settings.data.settings.excludedPhones ?? []} onSaved={settings.retry} /> : wait(settings, 'الأرقام المستبعدة'))
              : tab === 'cost' ? <CostTab /> : <DataTab />}
      </motion.div>
      <AnimatePresence>
        {tab === 'reps' && reps && (rep || show === 'new') && <RepForm key={`rep-${show}`} account={rep ?? null} onClose={close} onSaved={() => { accounts.retry(); close(); }} />}
        {tab === 'users' && users.data && reps && (member || show === 'new') && <UserForm key={`user-${show}`} user={member ?? null} accounts={reps} onClose={close} onSaved={() => { users.retry(); close(); }} />}
      </AnimatePresence>
    </>
  );
}

type Tab = (typeof TABS)[number]['value'];

// على الموبايل التبويبات أعرض من الشاشة، فالمختار بيتزحلق لحد ما يبان كله.
function Tabs({ value, onChange }: { value: Tab; onChange: (tab: Tab) => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const active = box.current?.querySelector('[aria-pressed=true]');
    if (!box.current || !active) return;
    const outer = box.current.getBoundingClientRect();
    const inner = active.getBoundingClientRect();
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    box.current.scrollBy({ left: inner.left + inner.width / 2 - outer.left - outer.width / 2, behavior: reduce ? 'auto' : 'smooth' });
  }, [value]);
  return (
    <motion.div ref={box} layoutScroll className="-mx-4 mt-4 overflow-x-auto px-4 py-1 [scrollbar-width:none]">
      <Segmented label="أقسام الإعدادات" value={value} options={TABS} onChange={onChange} className="flex w-fit bg-surface shadow-card" />
    </motion.div>
  );
}

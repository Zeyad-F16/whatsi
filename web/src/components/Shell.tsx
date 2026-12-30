import { Bell, CalendarCheck, ChevronsUpDown, CircleHelp, Ellipsis, FileText, Handshake, LayoutGrid, LogOut, MessagesSquare, Settings, Users } from 'lucide-react';
import { AnimatePresence } from 'motion/react';
import { useState } from 'react';
import { NavLink, Outlet, useLocation, useSearchParams } from 'react-router';
import { useAuth } from '../lib/auth';
import { ManagerAlertsProvider, useManagerAlerts } from '../lib/managerAlerts';
import { Avatar } from './Box';
import { CaptureNotice } from './CaptureNotice';
import { useFeedback } from './Feedback';
import { Popover, menuItem } from './Popover';
import { Sheet } from './Sheet';

const links = [{ to: '/', label: 'نظرة عامة', icon: LayoutGrid }, { to: '/chats', label: 'الشاتات', icon: MessagesSquare }, { to: '/reps', label: 'السيلز', icon: Users }, { to: '/deals', label: 'الصفقات', icon: Handshake }, { to: '/alerts', label: 'التنبيهات', icon: Bell }, { to: '/questions', label: 'أسئلة من غير إجابة', icon: CircleHelp }, { to: '/attendance', label: 'الحضور', icon: CalendarCheck }, { to: '/reports', label: 'التقارير', icon: FileText }];
// الشريط اللي تحت على الموبايل: الأكتر استخدامًا، والباقي في «المزيد».
const TABS = ['/', '/chats', '/reps', '/alerts'];
const settings = { to: '/settings', label: 'الإعدادات', icon: Settings };

// القايمة أيقونات بس، وبتتفتح بالأسماء مع الماوس أو الكيبورد أو لما قايمة الحساب تبقى مفتوحة.
const railText = 'whitespace-nowrap opacity-0 transition-opacity duration-150 group-hover/rail:opacity-100 group-has-[:focus-visible]/rail:opacity-100 group-has-[[aria-expanded=true]]/rail:opacity-100';

function UserMenu({ compact = false }: { compact?: boolean }) {
  const { user, logout } = useAuth();
  const { ask } = useFeedback();
  const name = user?.name || user?.username || '';
  const leave = async () => {
    if (await ask({ title: 'تخرج من واتسي؟', text: 'هتحتاج اسم المستخدم وكلمة السر عشان تدخل تاني.', confirm: 'خروج' })) await logout();
  };
  return (
    <Popover label="حسابك" panelClass={compact ? 'top-full mt-2 end-0' : 'bottom-full mb-2 inset-x-0'}
      className={compact ? '-m-1 block rounded-full p-1' : 'flex w-full items-center gap-3 overflow-hidden rounded-md p-1.5 text-start transition-colors hover:bg-subtle'}
      trigger={compact ? <Avatar name={name} /> : (
        <>
          <Avatar name={name} />
          <span className={`min-w-0 flex-1 ${railText}`}><span className="block truncate font-medium">{name}</span><span className="block truncate text-xs text-muted">{user?.isBoardMember ? 'مجلس الإدارة' : 'مدير مبيعات'}</span></span>
          <ChevronsUpDown size={16} className={`shrink-0 text-muted ${railText}`} aria-hidden="true" />
        </>
      )}>
      {(close) => <button type="button" role="menuitem" onClick={() => { close(); void leave(); }} className={menuItem}><LogOut size={17} aria-hidden="true" />خروج</button>}
    </Popover>
  );
}

/** عدد التنبيهات الفورية اللي لسه متشافتش، فوق أيقونة التنبيهات. */
function AlertCount({ n }: { n: number }) {
  if (!n) return null;
  return <span className="absolute -top-1.5 -end-2.5 flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-mark-bad px-1 text-xs leading-none font-medium text-on-action tabular-nums"><span className="sr-only">تنبيهات جديدة: </span>{n > 99 ? '+99' : n}</span>;
}

export const Shell = () => <ManagerAlertsProvider><Frame /></ManagerAlertsProvider>;

function Frame() {
  const { unseen } = useManagerAlerts();
  // الفترة والسيلز بيفضلوا زي ما هم بين الشاشات.
  const [params] = useSearchParams();
  const { user } = useAuth();
  const shown = user?.isBoardMember ? [...links, settings] : links;
  const kept = new URLSearchParams([...params].filter(([key]) => key === 'period' || key === 'rep')).toString();
  // لو فيه تنبيه فوري جديد، الشاشة بتفتح عليه على طول.
  const link = (to: string) => ({ pathname: to, search: to === '/alerts' && unseen ? `${kept}${kept && '&'}list=now` : kept });
  const badge = (to: string) => to === '/alerts' && <AlertCount n={unseen} />;
  const mark = <img src={`${import.meta.env.BASE_URL}whatsi-mark.png`} alt="" className="h-6 w-auto shrink-0" />;
  const { pathname } = useLocation();
  const [more, setMore] = useState(false);
  const tabs = shown.filter((l) => TABS.includes(l.to));
  const rest = shown.filter((l) => !TABS.includes(l.to));
  const restActive = rest.some((l) => l.to === pathname);
  const tab = (on: boolean) => `flex h-16 w-full flex-col items-center justify-center gap-1 text-xs transition-colors ${on ? 'font-medium text-ink' : 'text-muted'}`;
  const pill = (on: boolean) => `flex h-7 w-14 items-center justify-center rounded-full transition-colors duration-150 ${on ? 'bg-action text-on-action' : ''}`;
  return (
    <div className="safe-x min-h-dvh pb-[calc(5rem+env(safe-area-inset-bottom))] rail:ps-22 rail:pb-0">
      <header className="flex items-center gap-2 px-4 pt-4 md:px-6 rail:hidden">
        <span className="flex flex-1 items-center gap-2.5">{mark}<span className="text-lg font-medium">واتسي</span></span><UserMenu compact />
      </header>
      <nav aria-label="القائمة الرئيسية" className="fixed inset-x-0 bottom-0 z-30 safe-x safe-b border-t border-line bg-surface rail:hidden">
        <ul className="mx-auto flex max-w-2xl">
          {tabs.map(({ to, label, icon: Icon }) => <li key={to} className="flex-1"><NavLink to={link(to)} end className={({ isActive }) => tab(isActive)}>{({ isActive }) => <><span className={pill(isActive)}><span className="relative"><Icon size={20} aria-hidden="true" />{badge(to)}</span></span>{label}</>}</NavLink></li>)}
          <li className="flex-1"><button type="button" aria-haspopup="dialog" aria-expanded={more} onClick={() => setMore(true)} className={tab(restActive)}><span className={pill(restActive)}><Ellipsis size={20} aria-hidden="true" /></span>المزيد</button></li>
        </ul>
      </nav>
      <AnimatePresence>
        {more && (
          <Sheet title="باقي الشاشات" onClose={() => setMore(false)}>
            <ul className="grid grid-cols-2 gap-2 px-2">
              {rest.map(({ to, label, icon: Icon }) => <li key={to}><NavLink to={link(to)} end onClick={() => setMore(false)} className={({ isActive }) => `flex h-14 items-center gap-3 rounded-md px-4 transition-colors ${isActive ? 'bg-action font-medium text-on-action' : 'bg-subtle hover:bg-track'}`}><Icon size={19} className="shrink-0" aria-hidden="true" />{label}</NavLink></li>)}
            </ul>
          </Sheet>
        )}
      </AnimatePresence>
      <aside className="group/rail fixed inset-y-3 start-3 z-30 hidden w-19 flex-col overflow-hidden rounded-lg bg-surface p-3 shadow-card transition-[width,box-shadow] duration-250 ease-out hover:w-60 hover:shadow-pop has-[:focus-visible]:w-60 has-[[aria-expanded=true]]:w-60 rail:flex">
        <span className="flex h-12 items-center gap-3 px-2">{mark}<span className={`text-lg font-medium ${railText}`}>واتسي</span></span>
        <nav aria-label="القائمة الرئيسية" className="mt-6 min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
          <ul className="space-y-1.5">
            {shown.map(({ to, label, icon: Icon }) => (
              <li key={to}>
                <NavLink to={link(to)} end className={({ isActive }) => `flex h-12 items-center gap-4 rounded-md px-4 transition-colors ${isActive ? 'bg-action font-medium text-on-action' : 'text-muted hover:bg-subtle hover:text-ink'}`}>
                  <span className="relative shrink-0"><Icon size={20} aria-hidden="true" />{badge(to)}</span><span className={railText}>{label}</span>
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <UserMenu />
      </aside>
      <main className="min-w-0 p-4 md:p-6"><CaptureNotice /><Outlet /></main>
    </div>
  );
}

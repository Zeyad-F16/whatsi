import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useFeedback } from '../components/Feedback';
import { useApi } from './useApi';
import { LIVE_ALERT } from './useLive';

export type ManagerAlert = { id: string; kind: string; account_id: string | null; account_name: string | null; chat_id: string | null; title: string; detail: string | null; created_at: string };
type Value = { alerts: ManagerAlert[] | null; error: string; retry: () => void; seen: number; unseen: number; markSeen: () => void };

const SEEN_KEY = 'whatsi_alerts_seen_id';
const POLL = 60_000;
const Context = createContext<Value | null>(null);
const newest = (alerts: ManagerAlert[]) => Math.max(0, ...alerts.map((a) => Number(a.id) || 0));

/** العناوين متخزنة بإيموجي في الأول، والواجهة بتعرض نوع التنبيه بدالها. */
export const alertText = (title: string) => title.replace(/^[\p{Extended_Pictographic}\u{FE0F}\s]+/u, '');

/** التنبيهات الفورية. متاحة في كل الشاشات عشان العدد على القايمة والتنبيه أول ما يوصل. */
export function ManagerAlertsProvider({ children }: { children: ReactNode }) {
  const { toast } = useFeedback();
  const [tick, setTick] = useState(0);
  const { data, error, retry } = useApi<{ alerts: ManagerAlert[] }>('/alerts?limit=100', tick);
  const [seen, setSeen] = useState(() => Number(localStorage.getItem(SEEN_KEY)) || 0);
  const known = useRef<number | null>(null);
  const alerts = data?.alerts ?? null;

  useEffect(() => {
    const refresh = () => { if (!document.hidden) setTick((n) => n + 1); };
    const timer = window.setInterval(refresh, POLL);
    window.addEventListener(LIVE_ALERT, refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => { window.clearInterval(timer); window.removeEventListener(LIVE_ALERT, refresh); document.removeEventListener('visibilitychange', refresh); };
  }, []);

  useEffect(() => {
    if (!alerts) return;
    const before = known.current;
    known.current = Math.max(before ?? 0, newest(alerts));
    if (before === null) return;
    const fresh = alerts.filter((a) => Number(a.id) > before);
    if (fresh.length > 2) toast(`وصل ${fresh.length} تنبيهات جديدة. افتح شاشة التنبيهات.`, true);
    else fresh.forEach((a) => toast(alertText(a.title), true));
  }, [alerts, toast]);

  const markSeen = useCallback(() => {
    if (!alerts?.length) return;
    const top = newest(alerts);
    localStorage.setItem(SEEN_KEY, String(top));
    setSeen(top);
  }, [alerts]);
  const value = useMemo(() => ({ alerts, error, retry, seen, unseen: (alerts ?? []).filter((a) => Number(a.id) > seen).length, markSeen }), [alerts, error, retry, seen, markSeen]);
  return <Context value={value}>{children}</Context>;
}

export function useManagerAlerts() {
  const value = useContext(Context);
  if (!value) throw new Error('useManagerAlerts outside ManagerAlertsProvider');
  return value;
}

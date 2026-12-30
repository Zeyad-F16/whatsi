import { useEffect, useState } from 'react';
import { api } from './api';

const REFRESH_GAP = 20_000;
const POLL = 90_000;
/** بيتبعت على window لما تنبيه فوري يوصل. */
export const LIVE_ALERT = 'whatsi:alert';

/** version بتزيد لما رسايل جديدة توصل (مرة كل 20 ثانية بالكتير)، أو كل 90 ثانية احتياطي.
    الاتصال بيتقفل لما التاب يستخبى: المتصفح بيسمح بـ 6 اتصالات للسيرفر، فالتابات المفتوحة كانت بتعلّق الصفحة. */
export function useLive() {
  const [version, setVersion] = useState(0);
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    let last = Date.now();
    let source: EventSource | undefined;
    let queued: number | undefined;
    let dropTimer: number | undefined;
    let poll: number | undefined;
    let retry: number | undefined;
    let turn = 0; // رقم المحاولة: تذكرة وصلت بعد ما التاب استخبى متفتحش اتصال
    const bump = () => { last = Date.now(); setVersion((v) => v + 1); };
    const schedule = () => { queued ??= window.setTimeout(() => { queued = undefined; bump(); }, Math.max(1000, last + REFRESH_GAP - Date.now())); };

    const lost = () => { dropTimer ??= window.setTimeout(() => setOffline(true), 10_000); };
    const stop = () => {
      turn++;
      window.clearTimeout(retry);
      source?.close();
      source = undefined;
      window.clearInterval(poll);
      poll = undefined;
      window.clearTimeout(queued);
      window.clearTimeout(dropTimer);
      queued = undefined;
      dropTimer = undefined;
    };
    // التذكرة بتتستخدم مرة واحدة، فكل اتصال (أو رجوع بعد انقطاع) بياخد واحدة جديدة.
    const connect = async () => {
      const mine = ++turn;
      const again = () => { lost(); window.clearTimeout(retry); retry = window.setTimeout(() => void connect(), 5000); };
      let ticket: string;
      try { ({ ticket } = await api<{ ticket: string }>('/live-stream/ticket', { method: 'POST' })); } catch { if (mine === turn) again(); return; }
      if (mine !== turn) return;
      source = new EventSource(`/api/live-stream?ticket=${encodeURIComponent(ticket)}`);
      source.onopen = () => {
        window.clearTimeout(dropTimer);
        dropTimer = undefined;
        setOffline((was) => { if (was) schedule(); return false; });
      };
      source.onmessage = (event) => {
        const type = (JSON.parse(event.data) as { type?: string }).type;
        if (type === 'new_events' || type === 'batch_unread_updated') schedule();
        if (type === 'manager_alert') window.dispatchEvent(new Event(LIVE_ALERT));
      };
      // انقطاع ثواني عادي وبيرجع لوحده، فمبنقولش غير لو طوّل.
      source.onerror = () => { source?.close(); source = undefined; again(); };
    };
    const start = () => {
      if (poll || document.hidden) return;
      void connect();
      poll = window.setInterval(bump, POLL);
    };
    const resume = () => { if (!poll && !document.hidden) { start(); schedule(); } };
    const toggle = () => (document.hidden ? stop() : resume());

    start();
    document.addEventListener('visibilitychange', toggle);
    window.addEventListener('pagehide', stop);
    window.addEventListener('pageshow', resume);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', toggle);
      window.removeEventListener('pagehide', stop);
      window.removeEventListener('pageshow', resume);
    };
  }, []);

  return { version, offline };
}

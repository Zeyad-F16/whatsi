import { useEffect, useState } from 'react';
import { getToken } from './api';

const REFRESH_GAP = 20_000;
const POLL = 90_000;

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
    const bump = () => { last = Date.now(); setVersion((v) => v + 1); };
    const schedule = () => { queued ??= window.setTimeout(() => { queued = undefined; bump(); }, Math.max(1000, last + REFRESH_GAP - Date.now())); };

    const stop = () => {
      source?.close();
      source = undefined;
      window.clearInterval(poll);
      window.clearTimeout(queued);
      window.clearTimeout(dropTimer);
      queued = undefined;
      dropTimer = undefined;
    };
    const start = () => {
      if (source || document.hidden) return;
      source = new EventSource(`/api/live-stream?token=${encodeURIComponent(getToken() ?? '')}`);
      source.onopen = () => {
        window.clearTimeout(dropTimer);
        dropTimer = undefined;
        setOffline((was) => { if (was) schedule(); return false; });
      };
      source.onmessage = (event) => {
        const type = (JSON.parse(event.data) as { type?: string }).type;
        if (type === 'new_events' || type === 'batch_unread_updated') schedule();
      };
      // انقطاع ثواني عادي وبيرجع لوحده، فمبنقولش غير لو طوّل.
      source.onerror = () => { dropTimer ??= window.setTimeout(() => setOffline(true), 10_000); };
      poll = window.setInterval(bump, POLL);
    };
    const resume = () => { if (!source && !document.hidden) { start(); schedule(); } };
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

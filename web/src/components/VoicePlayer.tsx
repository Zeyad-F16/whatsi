import { LoaderCircle, Pause, Play } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ApiError, fetchBlob } from '../lib/api';
import { length } from '../lib/format';

/** فويس واحد بس بيشتغل في نفس الوقت. */
let playing: HTMLAudioElement | null = null;

/** سماع الفويس. الصوت بيتحمّل أول ما المستخدم يدوس، مش مع فتح الشات. dark: فوق رسالة السيلز السودا. */
export function VoicePlayer({ id, seconds, dark = false, className = '' }: { id: string; seconds: number | null; dark?: boolean; className?: string }) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const alive = useRef(true);
  const [state, setState] = useState<'idle' | 'loading' | 'playing' | 'paused'>('idle');
  const [at, setAt] = useState(0);
  const [total, setTotal] = useState(seconds ?? 0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      const el = audio.current;
      if (!el) return;
      el.pause();
      if (playing === el) playing = null;
      URL.revokeObjectURL(el.src);
      audio.current = null;
    };
  }, []);

  async function load() {
    const blob = await fetchBlob(`/audio/${encodeURIComponent(id)}/file`);
    if (!alive.current) return null;
    const el = new Audio(URL.createObjectURL(blob));
    el.onloadedmetadata = () => { if (Number.isFinite(el.duration)) setTotal(el.duration); };
    el.ontimeupdate = () => setAt(el.currentTime);
    el.onplay = () => setState('playing');
    el.onpause = () => setState('paused');
    el.onended = () => { el.currentTime = 0; setAt(0); setState('paused'); };
    audio.current = el;
    return el;
  }

  async function toggle() {
    if (state === 'loading') return;
    if (state === 'playing') return audio.current?.pause();
    setError(null);
    try {
      if (!audio.current) setState('loading');
      const el = audio.current ?? await load();
      if (!el) return;
      if (playing && playing !== el) playing.pause();
      playing = el;
      await el.play();
    } catch (err) {
      if (!alive.current) return;
      const name = err instanceof DOMException ? err.name : '';
      setState(audio.current ? 'paused' : 'idle');
      // AbortError: اتقفل قبل ما يبدأ. NotAllowedError: الآيفون عايز دوسة تانية بعد التحميل.
      if (name === 'AbortError' || name === 'NotAllowedError') return;
      setError(err instanceof ApiError
        ? err.status === 404 ? 'صوت الفويس ده مش محفوظ عندنا. اسمعه من واتساب.' : err.message
        : 'المتصفح ده مشغّلش الفويس. جرّب من متصفح تاني أو من اللابتوب.');
    }
  }

  const Icon = state === 'loading' ? LoaderCircle : state === 'playing' ? Pause : Play;
  const share = total > 0 ? Math.min(1, at / total) : 0;
  return (
    <div className={className}>
      <div dir="ltr" className="flex w-60 max-w-full items-center gap-3">
        <button type="button" onClick={toggle} aria-label={state === 'playing' ? 'وقف الفويس' : state === 'loading' ? 'الفويس بيحمّل' : 'اسمع الفويس'}
          className={`flex size-9 shrink-0 items-center justify-center rounded-full transition-colors pointer-coarse:size-11 ${dark ? 'bg-on-action text-action' : 'bg-action text-on-action hover:bg-action-strong'}`}>
          <Icon size={16} aria-hidden="true" className={state === 'loading' ? 'animate-spin' : ''} fill={state === 'loading' ? 'none' : 'currentColor'} />
        </button>
        <span className="relative flex h-9 min-w-0 flex-1 items-center rounded-sm has-focus-visible:outline-2 has-focus-visible:outline-offset-2 pointer-coarse:h-11">
          <span aria-hidden="true" className={`h-1 w-full overflow-hidden rounded-full ${dark ? 'bg-on-action/30' : 'bg-field'}`}>
            <span className={`block h-full rounded-full ${dark ? 'bg-on-action' : 'bg-action'}`} style={{ width: `${share * 100}%` }} />
          </span>
          <input type="range" min={0} max={total || 1} step={0.1} value={Math.min(at, total || 1)} disabled={state === 'idle' || state === 'loading'}
            aria-label="مكان السماع في الفويس" aria-valuetext={`${length(at)} من ${length(total)}`}
            onChange={(e) => { const to = Number(e.target.value); if (audio.current) audio.current.currentTime = to; setAt(to); }}
            className="absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-default" />
        </span>
        <span className={`shrink-0 text-xs tabular-nums ${dark ? 'text-on-action-muted' : 'text-muted'}`}>{length(state === 'idle' || state === 'loading' ? total : at)}</span>
      </div>
      {error && <p role="alert" className={`mt-1 text-xs ${dark ? '' : 'text-danger'}`}>{error}</p>}
    </div>
  );
}

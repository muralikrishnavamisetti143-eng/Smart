import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Download, PlayCircle } from 'lucide-react';
import { useAuth } from '@/auth/store';
import { env } from '@/config/env';
import { cn } from '@/lib/utils';
import { forRole } from './role';
import { GUIDE_ORDER, guide, minutes, type GuideId } from './videos';

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** Guide videos. Works before and after sign-in; opens on the video for the person's own role. */
export default function GuidePage() {
  const user = useAuth((s) => s.user);
  const [sp, setSp] = useSearchParams();
  const own: GuideId = user ? forRole(user) : 'newuser';
  const asked = sp.get('video') as GuideId | null;
  const id = asked && guide[asked] ? asked : own;
  const v = guide[id];
  const player = useRef<HTMLVideoElement>(null);
  const [now, setNow] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setNow(0);
    setFailed(false);
    document.title = `${v.title} · ${env.appName}`;
    return () => {
      document.title = env.appName;
    };
  }, [id, v.title]);

  const chapter = v.chapters.reduce((a, c, i) => (c.t <= now + 0.3 ? i : a), 0);
  const jump = (t: number) => {
    const p = player.current;
    if (!p) return;
    p.currentTime = t + 0.05;
    void p.play();
    p.scrollIntoView({ block: 'nearest' });
  };

  return (
    <div className="min-h-screen bg-slate-100/70">
      <header className="flex items-center gap-4 border-b border-slate-200 bg-white px-4 py-3 sm:px-6">
        <Link to={user ? '/' : '/login'} className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm font-medium text-brand-700 hover:bg-brand-50">
          <ArrowLeft className="h-4 w-4" aria-hidden /> {user ? 'Back to the application' : 'Back to sign in'}
        </Link>
        <h1 className="text-base font-semibold text-ink">How to use {env.appName}</h1>
      </header>

      <div className="mx-auto grid max-w-[1400px] gap-6 px-4 py-6 sm:px-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <main className="min-w-0">
          <video key={id} ref={player} controls playsInline preload="metadata" className="aspect-[16/10] w-full rounded-xl bg-slate-900" onTimeUpdate={(e) => setNow(e.currentTarget.currentTime)} onError={() => setFailed(true)} aria-label={v.title}>
            <source src={`${import.meta.env.BASE_URL}videos/${v.file}`} type="video/webm" onError={() => setFailed(true)} />
          </video>
          {failed && (
            <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
              This browser could not play the video. Please use an up-to-date Chrome, Edge or Firefox, or read the steps below.
            </p>
          )}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-ink">{v.title}</h2>
              <p className="text-sm text-ink-muted">{minutes(v.seconds)} with voice and text</p>
            </div>
            <a href={`${import.meta.env.BASE_URL}videos/${v.file}`} download={`hrms-guide-${id}.webm`} className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-ink hover:bg-slate-50">
              <Download className="h-4 w-4" aria-hidden /> Download video
            </a>
          </div>

          <h3 className="mt-6 text-sm font-semibold text-ink">{id === 'full' ? 'Parts of this video' : 'Steps in this video'}</h3>
          <ol className="mt-2 divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white">
            {v.chapters.map((c, i) => (
              <li key={c.t} className={cn('px-4 py-3', i === chapter && now > 0 && 'bg-brand-50/60')}>
                <button type="button" onClick={() => jump(c.t)} className="flex w-full items-center gap-3 text-left text-sm font-medium text-ink hover:text-brand-700" aria-label={`Play from ${c.title}, ${clock(c.t)}`}>
                  <span className="w-12 shrink-0 tabular-nums text-brand-700">{clock(c.t)}</span>
                  {c.title}
                </button>
                {c.steps.length > 0 && (
                  <ul className="mt-1.5 space-y-1 pl-[3.75rem] text-sm text-ink-soft">
                    {c.steps.map((s) => (
                      <li key={s}>{s}</li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ol>
        </main>

        <nav aria-label="Guide videos" className="lg:order-last">
          <h2 className="mb-2 text-sm font-semibold text-ink">All videos</h2>
          <ul className="space-y-2">
            {GUIDE_ORDER.map((k) => (
              <li key={k}>
                <button
                  type="button"
                  aria-current={k === id ? 'true' : undefined}
                  onClick={() => {
                    setSp({ video: k }, { replace: true });
                    window.scrollTo(0, 0);
                  }}
                  className={cn('flex w-full items-start gap-3 rounded-xl border px-3 py-2.5 text-left', k === id ? 'border-brand-600 bg-brand-50' : 'border-slate-200 bg-white hover:bg-slate-50')}
                >
                  <PlayCircle className={cn('mt-0.5 h-5 w-5 shrink-0', k === id ? 'text-brand-600' : 'text-ink-muted')} aria-hidden />
                  <span>
                    <span className="block text-sm font-medium text-ink">{guide[k].title}</span>
                    <span className="block text-xs text-ink-muted">
                      {minutes(guide[k].seconds)}
                      {k === own && (user ? ' · for your role' : ' · start here')}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </div>
  );
}

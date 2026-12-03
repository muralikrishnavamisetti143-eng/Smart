import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, CreditCard, Delete, KeyRound, LogIn, LogOut, QrCode, ScanLine, Wifi, WifiOff, XCircle } from 'lucide-react';
import { env } from '@/config/env';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { cn, dayjs, formatTime } from '@/lib/utils';
import { kioskApi } from '../api';
import type { IdentificationMethod, KioskIdentity, KioskPunchResult, PunchDirection } from '../types';

const TOKEN_KEY = 'hrms.kiosk.token';
const DEMO_TOKEN = 'KIOSK-DEMO-ICU01';

function readToken(): string | null {
  try {
    const url = new URL(window.location.href);
    const t = url.searchParams.get('token');
    if (t) {
      localStorage.setItem(TOKEN_KEY, t);
      url.searchParams.delete('token');
      window.history.replaceState(null, '', url.pathname + url.search);
      return t;
    }
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

type Screen = { kind: 'identify' } | { kind: 'confirm'; who: KioskIdentity } | { kind: 'result'; ok: boolean; tone: 'green' | 'amber' | 'gray' | 'red'; title: string; message: string; who?: KioskIdentity; result?: KioskPunchResult };

/** Public, full-screen kiosk (device-token auth; no user session). Identification by PIN / QR / card only â€” no biometrics. */
export default function KioskPage() {
  const [token, setToken] = useState<string | null>(() => readToken());
  if (!token) return <Pairing onPair={(t) => { try { localStorage.setItem(TOKEN_KEY, t); } catch { /* ignore */ } setToken(t); }} />;
  return <KioskRuntime token={token} onUnpair={() => { try { localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ } setToken(null); }} />;
}

function Shell({ children }: { children: ReactNode }) {
  return <div className="flex min-h-screen flex-col bg-slate-950 text-white antialiased">{children}</div>;
}

function Pairing({ onPair }: { onPair: (t: string) => void }) {
  const [value, setValue] = useState('');
  return (
    <Shell>
      <div className="m-auto w-full max-w-md px-6">
        <KeyRound className="mx-auto mb-4 h-12 w-12 text-sky-400" aria-hidden />
        <h1 className="text-center text-2xl font-semibold">Pair this kiosk</h1>
        <p className="mt-2 text-center text-slate-300">Enter the device token issued by IT on the Devices screen. It is stored only on this device.</p>
        <form
          className="mt-6 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (value.trim()) onPair(value.trim());
          }}
        >
          <label htmlFor="kiosk-token" className="sr-only">Device token</label>
          <input id="kiosk-token" value={value} onChange={(e) => setValue(e.target.value)} className="h-14 w-full rounded-xl border border-slate-700 bg-slate-900 px-4 font-mono text-lg text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none" placeholder="dvt_â€¦" autoComplete="off" />
          <button type="submit" disabled={!value.trim()} className="h-14 w-full rounded-xl bg-sky-500 text-lg font-semibold text-slate-950 disabled:opacity-40">
            Pair kiosk
          </button>
        </form>
        {env.useMockApi && (
          <button onClick={() => onPair(DEMO_TOKEN)} className="mt-4 w-full rounded-xl border border-slate-700 py-3 text-slate-200 hover:bg-slate-900">
            Demo: use ICU-ENTRY-01 kiosk
          </button>
        )}
      </div>
    </Shell>
  );
}

function useClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

function KioskRuntime({ token, onUnpair }: { token: string; onUnpair: () => void }) {
  const session = useQuery({ queryKey: ['kiosk', 'session', token], queryFn: () => kioskApi.session(token), retry: (n, err) => !apiErrorCode(err) && n < 3, refetchInterval: 5 * 60_000 });
  const [online, setOnline] = useState<boolean>(typeof navigator === 'undefined' ? true : navigator.onLine);
  const [lastSync, setLastSync] = useState<string | null>(null);
  const [screen, setScreen] = useState<Screen>({ kind: 'identify' });
  const [unpairOpen, setUnpairOpen] = useState(false);
  const now = useClock();
  const tapCount = useRef(0);

  const beat = useCallback(async () => {
    try {
      const r = await kioskApi.heartbeat(token, 0);
      setOnline(true);
      setLastSync(r.server_time);
    } catch (e) {
      setOnline(!!apiErrorCode(e));
    }
  }, [token]);

  useEffect(() => {
    beat();
    const t = setInterval(beat, 30_000);
    const on = () => { setOnline(true); beat(); };
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      clearInterval(t);
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, [beat]);

  // Auto-return to Identify.
  useEffect(() => {
    if (screen.kind === 'identify') return;
    const secs = screen.kind === 'confirm' ? 20 : session.data?.config.auto_reset_seconds ?? 6;
    const t = setTimeout(() => setScreen({ kind: 'identify' }), secs * 1000);
    return () => clearTimeout(t);
  }, [screen, session.data?.config.auto_reset_seconds]);

  if (session.isLoading) return <Shell><p className="m-auto text-xl text-slate-300">Starting kioskâ€¦</p></Shell>;
  if (session.isError) {
    const code = apiErrorCode(session.error);
    return (
      <Shell>
        <div className="m-auto max-w-md px-6 text-center">
          <XCircle className="mx-auto mb-4 h-14 w-14 text-red-400" aria-hidden />
          <h1 className="text-2xl font-semibold">{code === 'DEVICE_REVOKED' ? 'Kiosk token revoked' : code === 'DEVICE_UNREGISTERED' ? 'Kiosk not registered' : 'Cannot reach the server'}</h1>
          <p className="mt-2 text-slate-300">{apiErrorMessage(session.error)}</p>
          <p className="mt-2 text-slate-400">Staff can punch using the mobile app meanwhile.</p>
          <div className="mt-6 flex justify-center gap-3">
            <button onClick={() => session.refetch()} className="rounded-xl bg-slate-800 px-5 py-3">Retry</button>
            {code && <button onClick={onUnpair} className="rounded-xl border border-slate-600 px-5 py-3">Pair with a new token</button>}
          </div>
        </div>
      </Shell>
    );
  }
  const s = session.data!;

  return (
    <Shell>
      <header className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
        <button
          className="text-left"
          onClick={() => {
            tapCount.current += 1;
            setTimeout(() => (tapCount.current = 0), 1500);
            if (tapCount.current >= 5) setUnpairOpen(true);
          }}
          aria-label="Kiosk name"
        >
          <p className="text-lg font-semibold">{s.org_name}</p>
          <p className="text-sm text-slate-400">{s.device.facility_name} Â· {s.device.entry_point}</p>
        </button>
        <div className="text-right">
          <p className="text-3xl font-semibold tabular-nums">{dayjs(now).tz(env.timezone).format('hh:mm:ss A')}</p>
          <p className="text-sm text-slate-400">{dayjs(now).tz(env.timezone).format('dddd, DD MMMM YYYY')}</p>
        </div>
      </header>

      <main className="flex flex-1 items-center justify-center px-6 py-8">
        {screen.kind === 'identify' && <Identify token={token} methods={s.config.identification_methods} online={online} onIdentified={(who) => setScreen({ kind: 'confirm', who })} />}
        {screen.kind === 'confirm' && (
          <Confirm
            token={token}
            who={screen.who}
            showPhoto={s.config.display_photo}
            onCancel={() => setScreen({ kind: 'identify' })}
            onDone={(sc) => {
              setScreen(sc);
              setLastSync(new Date().toISOString());
            }}
          />
        )}
        {screen.kind === 'result' && <Result screen={screen} onNext={() => setScreen({ kind: 'identify' })} />}
      </main>

      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 px-6 py-3 text-sm" role="status" aria-live="polite">
        <span className={cn('inline-flex items-center gap-2 font-medium', online ? 'text-emerald-400' : 'text-red-400')}>
          {online ? <Wifi className="h-4 w-4" aria-hidden /> : <WifiOff className="h-4 w-4" aria-hidden />}
          {online ? 'Online' : 'Offline â€” use the mobile app'}
        </span>
        <span className="text-slate-400">Pending sync: 0</span>
        <span className="text-slate-400">Last sync: {lastSync ? formatTime(lastSync) : 'â€”'}</span>
        <span className="font-mono text-slate-500">{s.device.device_code}</span>
      </footer>

      {unpairOpen && <UnpairDialog code={s.device.device_code} onCancel={() => setUnpairOpen(false)} onConfirm={onUnpair} />}
    </Shell>
  );
}

const METHOD_META: Record<IdentificationMethod, { label: string; Icon: typeof KeyRound }> = {
  pin: { label: 'Code + PIN', Icon: KeyRound },
  qr: { label: 'Scan QR', Icon: QrCode },
  card: { label: 'Tap card', Icon: CreditCard },
};

function Identify({ token, methods, online, onIdentified }: { token: string; methods: IdentificationMethod[]; online: boolean; onIdentified: (w: KioskIdentity) => void }) {
  const [method, setMethod] = useState<IdentificationMethod>(methods[0] ?? 'pin');
  const [code, setCode] = useState('');
  const [pin, setPin] = useState('');
  const [scan, setScan] = useState('');
  const [field, setField] = useState<'code' | 'pin'>('code');
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const scanRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (method !== 'pin') scanRef.current?.focus();
  }, [method]);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const who = await kioskApi.identify(token, method === 'pin' ? { method, employee_code: code.trim(), pin } : { method, code: scan.trim() });
      onIdentified(who);
    } catch (e) {
      setError({ code: apiErrorCode(e), message: apiErrorMessage(e, 'Could not identify. Try again.') });
      setPin('');
      setScan('');
    } finally {
      setBusy(false);
    }
  };

  const press = (k: string) => {
    setError(null);
    if (field === 'code') setCode((c) => (k === 'âŒ«' ? c.slice(0, -1) : (c + k).slice(0, 16)));
    else setPin((p) => (k === 'âŒ«' ? p.slice(0, -1) : (p + k).slice(0, 6)));
  };

  return (
    <div className="w-full max-w-xl">
      <h1 className="text-center text-3xl font-semibold">Identify yourself to punch</h1>
      {methods.length > 1 && (
        <div className="mt-6 grid gap-2" style={{ gridTemplateColumns: `repeat(${methods.length}, minmax(0, 1fr))` }} role="tablist">
          {methods.map((m) => {
            const { Icon, label } = METHOD_META[m];
            return (
              <button key={m} role="tab" aria-selected={method === m} onClick={() => { setMethod(m); setError(null); }} className={cn('flex h-14 items-center justify-center gap-2 rounded-xl text-lg font-medium', method === m ? 'bg-sky-500 text-slate-950' : 'bg-slate-800 text-slate-200')}>
                <Icon className="h-5 w-5" aria-hidden /> {label}
              </button>
            );
          })}
        </div>
      )}

      {!online && <p className="mt-4 rounded-xl bg-red-950 p-3 text-center text-red-200">Kiosk is offline. Identification needs the server â€” please use the mobile app.</p>}

      {method === 'pin' ? (
        <div className="mt-6">
          <div className="grid grid-cols-2 gap-3">
            <button onClick={() => setField('code')} className={cn('rounded-xl border-2 p-3 text-left', field === 'code' ? 'border-sky-400' : 'border-slate-700')}>
              <span className="block text-xs uppercase tracking-wide text-slate-400">Employee code</span>
              <span className="block min-h-[32px] font-mono text-2xl">{code || <span className="text-slate-600">CGH-0000</span>}</span>
            </button>
            <button onClick={() => setField('pin')} className={cn('rounded-xl border-2 p-3 text-left', field === 'pin' ? 'border-sky-400' : 'border-slate-700')}>
              <span className="block text-xs uppercase tracking-wide text-slate-400">PIN</span>
              <span className="block min-h-[32px] text-2xl tracking-[0.4em]">{'â€¢'.repeat(pin.length) || <span className="text-slate-600">â€¢â€¢â€¢â€¢</span>}</span>
            </button>
          </div>
          {field === 'code' && (
            <div className="mt-3 flex flex-wrap gap-2">
              {['CGH-', 'NWC-', 'WFC-'].map((p) => (
                <button key={p} onClick={() => setCode(p)} className="rounded-lg bg-slate-800 px-4 py-2 font-mono text-lg">
                  {p}
                </button>
              ))}
            </div>
          )}
          <div className="mt-4 grid grid-cols-3 gap-3">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'âŒ«', '0', 'OK'].map((k) => (
              <button
                key={k}
                onClick={() => (k === 'OK' ? (field === 'code' ? setField('pin') : submit()) : press(k))}
                disabled={busy || (k === 'OK' && (field === 'code' ? !code : pin.length < 4 || !code))}
                className={cn('h-16 rounded-xl text-2xl font-semibold transition active:scale-95 disabled:opacity-40', k === 'OK' ? 'bg-emerald-500 text-slate-950' : k === 'âŒ«' ? 'bg-slate-700' : 'bg-slate-800')}
                aria-label={k === 'âŒ«' ? 'Delete' : k === 'OK' ? (field === 'code' ? 'Next' : 'Submit') : k}
              >
                {k === 'âŒ«' ? <Delete className="mx-auto h-6 w-6" /> : k === 'OK' ? (field === 'code' ? 'Next' : busy ? 'â€¦' : 'OK') : k}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <form
          className="mt-8 text-center"
          onSubmit={(e) => {
            e.preventDefault();
            if (scan.trim()) submit();
          }}
        >
          <ScanLine className="mx-auto h-20 w-20 text-sky-400" aria-hidden />
          <p className="mt-3 text-xl text-slate-200">{method === 'qr' ? 'Hold your personal QR (mobile app) to the scanner' : 'Tap your access card on the reader'}</p>
          <label htmlFor="kiosk-scan" className="sr-only">Scanned code</label>
          <input ref={scanRef} id="kiosk-scan" value={scan} onChange={(e) => setScan(e.target.value)} autoComplete="off" className="mt-5 h-14 w-full rounded-xl border border-slate-700 bg-slate-900 px-4 text-center font-mono text-lg focus:border-sky-400 focus:outline-none" placeholder={method === 'qr' ? 'HRMSQR:â€¦' : 'Card UID'} />
          <button type="submit" disabled={!scan.trim() || busy} className="mt-3 h-14 w-full rounded-xl bg-emerald-500 text-lg font-semibold text-slate-950 disabled:opacity-40">
            {busy ? 'Checkingâ€¦' : 'Continue'}
          </button>
        </form>
      )}

      {error && (
        <div className={cn('mt-5 flex items-start gap-3 rounded-xl p-4 text-lg', error.code === 'PIN_LOCKED' ? 'bg-amber-950 text-amber-100' : 'bg-red-950 text-red-100')} role="alert">
          <AlertTriangle className="mt-1 h-5 w-5 shrink-0" aria-hidden />
          <span>{error.message}</span>
        </div>
      )}
      {env.useMockApi && method === 'pin' && <p className="mt-4 text-center text-sm text-slate-500">Demo: code CGH-0008, PIN = last 4 digits of the code (0008).</p>}
    </div>
  );
}

function Confirm({ token, who, showPhoto, onCancel, onDone }: { token: string; who: KioskIdentity; showPhoto: boolean; onCancel: () => void; onDone: (s: Screen) => void }) {
  const [busy, setBusy] = useState<PunchDirection | null>(null);
  const punch = async (direction: PunchDirection) => {
    setBusy(direction);
    const clientPunchId = `kiosk-${crypto.randomUUID()}`;
    try {
      const r = await kioskApi.punch(token, { identify_token: who.identify_token, direction, client_punch_id: clientPunchId, device_time: new Date().toISOString() });
      if (r.status === 'duplicate') onDone({ kind: 'result', ok: true, tone: 'gray', title: 'Already recorded', message: r.message, who, result: r });
      else if (r.validation === 'flagged') onDone({ kind: 'result', ok: true, tone: 'amber', title: `${direction === 'in' ? 'Check-in' : 'Check-out'} recorded â€” needs review`, message: r.message, who, result: r });
      else onDone({ kind: 'result', ok: true, tone: 'green', title: `${direction === 'in' ? 'Checked in' : 'Checked out'} at ${formatTime(r.timestamp)}`, message: `${direction === 'in' ? 'Have a good shift' : 'Thank you'}, ${who.employee.name.split(' ')[0]}.`, who, result: r });
    } catch (e) {
      onDone({ kind: 'result', ok: false, tone: 'red', title: 'Punch not recorded', message: apiErrorMessage(e, 'The kiosk could not reach the server. Please use the mobile app.'), who });
    } finally {
      setBusy(null);
    }
  };
  const initials = who.employee.name.split(' ').map((p) => p[0]).slice(0, 2).join('');
  return (
    <div className="w-full max-w-2xl text-center">
      <div className="mx-auto flex h-28 w-28 items-center justify-center overflow-hidden rounded-full bg-sky-900 text-4xl font-semibold text-sky-100">
        {showPhoto && who.employee.photo_url ? <img src={who.employee.photo_url} alt="" className="h-full w-full object-cover" /> : initials}
      </div>
      <p className="mt-4 text-sm uppercase tracking-wide text-slate-400">Is this you?</p>
      <h1 className="mt-1 text-4xl font-semibold">{who.employee.name}</h1>
      <p className="mt-1 text-lg text-slate-300">
        {who.employee.employee_code} Â· {who.employee.designation} Â· {who.employee.department}
      </p>
      <p className="mt-3 text-lg text-slate-300">
        {who.shift ? `Today: ${who.shift.name} shift ${who.shift.start}â€“${who.shift.end}` : 'No shift rostered today'}
        {who.last_punch ? ` Â· last ${who.last_punch.direction} ${formatTime(who.last_punch.timestamp)}` : ''}
      </p>
      <div className="mt-8 grid grid-cols-2 gap-4">
        {(['in', 'out'] as PunchDirection[]).map((d) => (
          <button
            key={d}
            onClick={() => punch(d)}
            disabled={!!busy}
            className={cn(
              'flex h-28 flex-col items-center justify-center gap-2 rounded-2xl text-2xl font-semibold transition active:scale-95 disabled:opacity-50',
              d === 'in' ? 'bg-emerald-500 text-slate-950' : 'bg-sky-500 text-slate-950',
              who.next_direction !== d && 'opacity-70 ring-0',
              who.next_direction === d && 'ring-4 ring-white/70',
            )}
          >
            {d === 'in' ? <LogIn className="h-8 w-8" aria-hidden /> : <LogOut className="h-8 w-8" aria-hidden />}
            {busy === d ? 'Savingâ€¦' : d === 'in' ? 'Check in' : 'Check out'}
            {who.next_direction === d && <span className="text-xs font-medium uppercase tracking-wide">suggested</span>}
          </button>
        ))}
      </div>
      <button onClick={onCancel} disabled={!!busy} className="mt-6 rounded-xl border border-slate-600 px-8 py-3 text-lg text-slate-200">
        Not me â€” cancel
      </button>
    </div>
  );
}

function Result({ screen, onNext }: { screen: Extract<Screen, { kind: 'result' }>; onNext: () => void }) {
  const tone = {
    green: { Icon: CheckCircle2, cls: 'text-emerald-400' },
    amber: { Icon: AlertTriangle, cls: 'text-amber-400' },
    gray: { Icon: CheckCircle2, cls: 'text-slate-300' },
    red: { Icon: XCircle, cls: 'text-red-400' },
  }[screen.tone];
  return (
    <button onClick={onNext} className="w-full max-w-2xl text-center" aria-live="assertive">
      <tone.Icon className={cn('mx-auto h-28 w-28', tone.cls)} aria-hidden />
      <h1 className="mt-4 text-4xl font-semibold">{screen.title}</h1>
      {screen.who && <p className="mt-2 text-2xl text-slate-200">{screen.who.employee.name}</p>}
      <p className="mt-3 text-xl text-slate-300">{screen.message}</p>
      {screen.result && <p className="mt-2 font-mono text-sm text-slate-500">Ref {screen.result.capture_id}</p>}
      <p className="mt-8 text-sm text-slate-500">Tap anywhere to continue</p>
    </button>
  );
}

function UnpairDialog({ code, onCancel, onConfirm }: { code: string; onCancel: () => void; onConfirm: () => void }) {
  const [v, setV] = useState('');
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6" role="dialog" aria-modal="true" aria-label="Admin: unpair kiosk">
      <div className="w-full max-w-sm rounded-2xl bg-slate-900 p-6">
        <h2 className="text-xl font-semibold">Admin â€” unpair kiosk</h2>
        <p className="mt-2 text-sm text-slate-300">Removes the device token from this screen. Type the device code to confirm.</p>
        <input value={v} onChange={(e) => setV(e.target.value)} className="mt-4 h-12 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 font-mono" placeholder={code} aria-label="Device code" />
        <div className="mt-4 flex justify-end gap-2">
          <button onClick={onCancel} className="rounded-lg bg-slate-800 px-4 py-2">Cancel</button>
          <button onClick={onConfirm} disabled={v.trim().toUpperCase() !== code} className="rounded-lg bg-red-600 px-4 py-2 font-medium disabled:opacity-40">Unpair</button>
        </div>
      </div>
    </div>
  );
}

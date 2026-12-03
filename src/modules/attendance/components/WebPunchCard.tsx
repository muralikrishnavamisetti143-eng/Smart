import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Crosshair, LogIn, LogOut, MapPin, XCircle } from 'lucide-react';
import { Alert, Badge, Button, Card, Field, Select, Skeleton } from '@/components/ui';
import { Can } from '@/auth/guards';
import { env } from '@/config/env';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { cn, formatTime } from '@/lib/utils';
import { keys, submitPunch } from '../api';
import { REASON_LABEL, WORK_MODE_LABEL } from '../constants';
import { offsetMeters } from '../geo';
import type { MyToday, PunchDirection, PunchReason, PunchValidation } from '../types';
import { DailyStatusBadge, ShiftLabel } from './shared';

type Sim = 'real' | 'inside' | 'outside' | 'low_accuracy' | 'mock';
interface Outcome {
  result: PunchValidation;
  reason?: PunchReason | string | null;
  message: string;
  time?: string;
  direction: PunchDirection;
}

const KNOWN_REASONS = new Set(Object.keys(REASON_LABEL));

function getPosition(): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) return reject(new Error('unsupported'));
    navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 });
  });
}

/** Web punch for desk staff: location captured at punch time only (no tracking); idempotent via client_punch_id. */
export function WebPunchCard({ today, loading }: { today?: MyToday; loading?: boolean }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<string | null>(null);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [lastFix, setLastFix] = useState<{ accuracy: number } | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [sim, setSim] = useState<Sim>('inside');
  const pendingId = useRef<string | null>(null);

  if (loading || !today) return <Skeleton className="h-72 w-full" />;
  const dir = today.next_direction;
  const needsLocation = today.work_mode.mode !== 'anywhere';
  const webAllowed = today.work_mode.allowed_sources.includes('web');
  const primary = today.fences[0];

  const acquire = async (): Promise<{ lat: number; lng: number; accuracy_m: number } | null> => {
    if (env.useMockApi && sim !== 'real') {
      const c = primary?.center ?? { lat: 12.9756, lng: 77.6066 };
      const r = primary?.radius_m ?? 150;
      const p = sim === 'outside' ? offsetMeters(c, r + 120, 40) : offsetMeters(c, r * 0.2, -r * 0.15);
      const acc = sim === 'low_accuracy' ? today.accuracy_threshold_m + 60 : 14;
      return { lat: p.lat, lng: p.lng, accuracy_m: acc };
    }
    const pos = await getPosition();
    return { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy_m: Math.round(pos.coords.accuracy) };
  };

  const punch = async () => {
    setBusy(true);
    setGpsError(null);
    setOutcome(null);
    let loc: { lat: number; lng: number; accuracy_m: number } | null = null;
    try {
      if (needsLocation || (env.useMockApi && sim !== 'real')) {
        setStage('Getting your location…');
        try {
          loc = await acquire();
          if (loc) setLastFix({ accuracy: loc.accuracy_m });
        } catch (e) {
          const code = (e as GeolocationPositionError)?.code;
          const msg =
            code === 1
              ? 'Location permission was denied. Allow location for this site in your browser settings, or punch at a kiosk.'
              : code === 3
                ? 'Getting your location timed out. Move near a window or retry; you can also use a kiosk.'
                : 'Location is unavailable on this device. Use a kiosk or the mobile app.';
          setGpsError(msg);
          if (needsLocation) return;
        }
      }
      setStage('Submitting punch…');
      pendingId.current ??= crypto.randomUUID();
      const res = await submitPunch({
        direction: dir,
        source: 'web',
        client_punch_id: pendingId.current,
        device_time: new Date().toISOString(),
        location: loc,
        mock_flag: env.useMockApi && sim === 'mock',
      });
      pendingId.current = null;
      setOutcome({ result: res.result, reason: res.reason_code, message: res.message, time: res.event.timestamp, direction: dir });
    } catch (err) {
      const code = apiErrorCode(err);
      const isNetwork = !code;
      if (!isNetwork) pendingId.current = null; // definitive answer; a network error keeps the id for a safe retry
      if (code && (KNOWN_REASONS.has(code) || code === 'REJECTED')) setOutcome({ result: 'rejected', reason: code, message: apiErrorMessage(err), direction: dir });
      else setOutcome({ result: 'rejected', reason: code ?? 'NETWORK', message: isNetwork ? `${apiErrorMessage(err)} Your punch was not confirmed — retry (it will not be duplicated).` : apiErrorMessage(err), direction: dir });
    } finally {
      setBusy(false);
      setStage(null);
      qc.invalidateQueries({ queryKey: keys.all });
    }
  };

  const rec = today.record;
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-ink-muted">Today's shift</p>
          <p className="mt-1 text-lg font-semibold text-ink">
            <ShiftLabel shift={today.shift} />
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Badge tone="blue" icon={<MapPin className="h-3 w-3" aria-hidden />}>
              {WORK_MODE_LABEL[today.work_mode.mode]}
              {today.work_mode.today_rule ? ` · ${today.work_mode.today_rule} day` : ''}
            </Badge>
            {rec && <DailyStatusBadge status={rec.status} />}
          </div>
          {today.fences.length > 0 && needsLocation && (
            <p className="mt-2 text-xs text-ink-muted">
              Valid location: {today.fences.map((f) => f.name).join(' · ')} · GPS accuracy ≤ {today.accuracy_threshold_m} m
            </p>
          )}
        </div>
        <div className="grid grid-cols-2 gap-6 text-sm">
          <div>
            <p className="text-xs text-ink-muted">First in</p>
            <p className="text-lg font-semibold text-ink">{rec?.first_in ? formatTime(rec.first_in) : '—'}</p>
          </div>
          <div>
            <p className="text-xs text-ink-muted">Last out</p>
            <p className="text-lg font-semibold text-ink">{rec?.last_out ? formatTime(rec.last_out) : '—'}</p>
          </div>
        </div>
      </div>

      <Can permission="self.attendance.punch" fallback={<Alert tone="blue" className="mt-5">Punching is not enabled for your role.</Alert>}>
        <div className="mt-6 border-t border-slate-100 pt-5">
          {today.period_locked ? (
            <Alert tone="red" title="Period locked">The attendance period for today is locked. Contact HR.</Alert>
          ) : !webAllowed ? (
            <Alert tone="amber" title="Web punch not allowed">Your work mode ({WORK_MODE_LABEL[today.work_mode.mode]}) does not allow web punches. Use the mobile app or a kiosk.</Alert>
          ) : (
            <div className="flex flex-col gap-4 sm:flex-row sm:items-end">
              <Button size="lg" variant={dir === 'in' ? 'success' : 'primary'} className="h-14 min-w-[200px] justify-center text-base" loading={busy} icon={dir === 'in' ? <LogIn className="h-5 w-5" /> : <LogOut className="h-5 w-5" />} onClick={punch}>
                {busy ? stage ?? 'Working…' : dir === 'in' ? 'Check in' : 'Check out'}
              </Button>
              {env.useMockApi && (
                <Field label="Demo location (mock mode only)" className="sm:w-72" htmlFor="sim-loc">
                  <Select
                    id="sim-loc"
                    value={sim}
                    onChange={(e) => setSim(e.target.value as Sim)}
                    options={[
                      { value: 'inside', label: 'Simulate: inside my fence' },
                      { value: 'outside', label: 'Simulate: ~120 m outside the fence' },
                      { value: 'low_accuracy', label: 'Simulate: poor GPS accuracy' },
                      { value: 'mock', label: 'Simulate: mock-location app' },
                      { value: 'real', label: 'Use my real browser location' },
                    ]}
                  />
                </Field>
              )}
              {lastFix && (
                <p className="inline-flex items-center gap-1 text-xs text-ink-muted">
                  <Crosshair className="h-3.5 w-3.5" aria-hidden /> Last fix ±{lastFix.accuracy} m {lastFix.accuracy > today.accuracy_threshold_m ? '(above threshold)' : ''}
                </p>
              )}
            </div>
          )}
          {gpsError && <Alert tone="amber" className="mt-4" title="Location needed">{gpsError}</Alert>}
          {outcome && <PunchOutcome o={outcome} />}
          <p className="mt-4 text-xs text-ink-muted">Your location is read once, only when you press the button — there is no background tracking.</p>
        </div>
      </Can>
    </Card>
  );
}

function PunchOutcome({ o }: { o: Outcome }) {
  const map = {
    accepted: { Icon: CheckCircle2, cls: 'border-emerald-200 bg-emerald-50 text-emerald-900', title: `${o.direction === 'in' ? 'Checked in' : 'Checked out'}${o.time ? ` at ${formatTime(o.time)}` : ''}` },
    flagged: { Icon: AlertTriangle, cls: 'border-amber-200 bg-amber-50 text-amber-900', title: 'Recorded — needs approval' },
    rejected: { Icon: XCircle, cls: 'border-red-200 bg-red-50 text-red-900', title: 'Punch not recorded' },
  }[o.result];
  return (
    <div className={cn('mt-4 flex gap-3 rounded-xl border p-4', map.cls)} role={o.result === 'rejected' ? 'alert' : 'status'}>
      <map.Icon className="mt-0.5 h-6 w-6 shrink-0" aria-hidden />
      <div>
        <p className="font-semibold">{map.title}</p>
        <p className="mt-0.5 text-sm">{o.message}</p>
        {o.reason && (
          <p className="mt-1 text-xs">
            Reason code: <span className="font-mono">{o.reason}</span>
            {REASON_LABEL[o.reason as PunchReason] ? ` — ${REASON_LABEL[o.reason as PunchReason]}` : ''}
          </p>
        )}
      </div>
    </div>
  );
}

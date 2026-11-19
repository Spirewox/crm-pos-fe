'use client';

import { useEffect, useState } from 'react';
import { BellOff, BellRing, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { disablePush, enablePush, pushState, type PushState } from '@/lib/push';

/** "Enable notifications" for system notifications with the app closed. Hidden where push is not available. */
export function PushToggle() {
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    void pushState().then(next => { if (active) setState(next); }).catch(() => { if (active) setState('unavailable'); });
    return () => { active = false; };
  }, []);

  if (!state || state === 'unsupported' || state === 'unavailable') return null;
  if (state === 'denied') {
    return <p className="flex min-h-10 items-center gap-2 text-xs text-[var(--color-ink-dim)]"><BellOff size={16} />Notifications are blocked in this browser&apos;s site settings</p>;
  }

  const toggle = async () => {
    setBusy(true);
    try {
      const next = state === 'on' ? await disablePush() : await enablePush();
      setState(next);
      if (next === 'on') toast.success('Notifications enabled on this till');
      else if (next === 'denied') toast.info('Notifications were blocked. Allow them in the browser’s site settings.');
    } catch {
      toast.error('Could not change notifications. Check the connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <button type="button" disabled={busy} className="flex min-h-10 items-center gap-2 text-sm font-semibold disabled:opacity-60" onClick={() => void toggle()}>
      {busy ? <Loader2 size={16} className="animate-spin" /> : state === 'on' ? <BellOff size={16} /> : <BellRing size={16} />}
      {state === 'on' ? 'Turn off notifications' : 'Enable notifications'}
    </button>
  );
}

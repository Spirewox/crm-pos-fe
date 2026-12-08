'use client';
import { useEffect, useState } from 'react';
import { useTill } from '@/contexts/till-context';
import { claimTransferReminder, resolveTransferCredit, snoozeTransferReminder, type TransferReminder } from '@/lib/checkouts';
import { fmt } from '@/lib/money';

export function TransferReminderPrompt() {
  const { cashier, online, shift } = useTill();
  const [item, setItem] = useState<TransferReminder | null>(null);
  const [action, setAction] = useState<'confirm' | 'void' | null>(null);
  const [account, setAccount] = useState('');
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (item || !online || cashier?.role !== 'manager') return;
    let disposed = false;
    let pending = false;
    const poll = async () => {
      if (pending) return;
      pending = true;
      try {
        const result = await claimTransferReminder();
        if (!disposed && result.data) setItem(result.data);
      } catch {
        // The next poll retries when the till reconnects or signs in.
      } finally { pending = false; }
    };
    void poll();
    const timer = setInterval(() => void poll(), 15_000);
    return () => { disposed = true; clearInterval(timer); };
  }, [item, online, cashier?.id, cashier?.role]);

  if (!item || cashier?.role !== 'manager') return null;
  const close = () => { setItem(null); setAction(null); setAccount(''); setReference(''); setError(''); };
  const submit = async (choice: 'snooze' | 'void' | 'confirm') => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (choice === 'snooze') await snoozeTransferReminder(item.id);
      else await resolveTransferCredit(item.id, {
        action: choice, confirmed: choice === 'confirm', account, externalReference: reference, shiftId: shift?.id,
      });
      close();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not update the sale'); }
    finally { setBusy(false); }
  };

  return (
    <div className="modal-backdrop fixed inset-0 z-[60] grid place-items-center p-4">
      <section role="dialog" aria-modal="true" aria-label="Transfer needs confirmation" className="modal-shell w-full max-w-md space-y-3 rounded-2xl p-4">
        <h2 className="text-lg font-bold">Transfer needs confirmation</h2>
        <p>{item.customerName} · {fmt(item.totalKobo)}</p>
        <p className="text-sm">This sale is recorded as full credit. Verify the transfer before recording payment.</p>
        <p className="text-xs">Sale {item.reference}</p>
        {error && <p role="alert">{error}</p>}
        {action === 'confirm' ? <form className="grid gap-3" onSubmit={event => { event.preventDefault(); void submit('confirm'); }}>
          <label>Receiving account<input required value={account} onChange={event => setAccount(event.target.value)} className="field-control block min-h-11 w-full rounded-lg px-3" /></label>
          <label>Transfer receipt reference<input required value={reference} onChange={event => setReference(event.target.value)} className="field-control block min-h-11 w-full rounded-lg px-3" /></label>
          <button disabled={busy || !account.trim() || !reference.trim()} className="primary-action min-h-11 rounded-lg">Confirm transfer received</button>
        </form> : action === 'void' ? <>
          <p>Void this sale and return its items to stock?</p>
          <button disabled={busy} className="primary-action min-h-11 w-full rounded-lg" onClick={() => void submit('void')}>Confirm void</button>
        </> : <div className="grid gap-2">
          <button disabled={busy} className="primary-action min-h-11 rounded-lg" onClick={() => setAction('confirm')}>Record payment</button>
          <button disabled={busy} className="secondary-action min-h-11 rounded-lg" onClick={() => setAction('void')}>Void sale</button>
          <button disabled={busy} className="secondary-action min-h-11 rounded-lg" onClick={() => void submit('snooze')}>Remind me in 5 minutes</button>
        </div>}
        <button disabled={busy} className="min-h-11 w-full underline" onClick={action ? () => setAction(null) : close}>{action ? 'Back' : 'Dismiss'}</button>
      </section>
    </div>
  );
}

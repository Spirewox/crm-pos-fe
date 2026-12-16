'use client';

import { useRouter } from 'next/navigation';
import { AlertTriangle } from 'lucide-react';
import { useLiveTill } from '@/contexts/live-till-context';

/** Pop-up for a payment the reviewer rejected, or a sale the reviewer cancelled. One at a time. */
export function PaymentReviewAlert() {
  const { alerts, dismissAlert } = useLiveTill();
  const router = useRouter();
  const alert = alerts[0];
  if (!alert) return null;
  const rejected = alert.kind === 'payment-review-rejected';
  const sale = alert.reference ? ` ${alert.reference}` : '';
  const title = rejected ? `Payment rejected for sale${sale}` : `Sale${sale} was cancelled`;
  return <div className="modal-backdrop fixed inset-0 z-[70] grid place-items-center p-4">
    <section role="alertdialog" aria-modal="true" aria-label={title} className="modal-shell w-full max-w-sm space-y-3 rounded-2xl p-5">
      <h2 className="flex items-start gap-2 text-lg font-black"><AlertTriangle size={20} className="mt-1 shrink-0 text-[var(--color-warn)]" />{title}</h2>
      <p className="text-sm">{alert.message ? `Reason: ${alert.message}` : 'The reviewer gave no reason.'}</p>
      <p className="text-sm text-[var(--color-ink-dim)]">{rejected
        ? 'The customer has the goods, so check the payment with them and submit it again.'
        : 'The reviewer cancelled the sale and released the stock.'}</p>
      {rejected && alert.reference && <button autoFocus className="primary-action min-h-12 w-full rounded-lg px-3 text-sm font-bold" onClick={() => {
        dismissAlert(alert.id);
        router.push('/history?review=' + encodeURIComponent(alert.reference!));
      }}>Open sale and resubmit</button>}
      <button autoFocus={!rejected} className="min-h-11 w-full rounded-lg border border-[var(--color-line)] font-bold" onClick={() => dismissAlert(alert.id)}>{rejected ? 'Later' : 'OK'}</button>
    </section>
  </div>;
}

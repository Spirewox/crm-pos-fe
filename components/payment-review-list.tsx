'use client';

import type { Checkout } from '@/lib/checkouts';
import { fmt } from '@/lib/money';
import { receiptDate } from '@/lib/receipt';
import { reviewStateLabels } from '@/lib/payment-review';

/** Sales sent for payment review that are not settled yet: waiting, being applied, or rejected. */
export function WaitingForReviewList({ rows, onOpen, busy }: { rows: Checkout[]; onOpen: (row: Checkout) => void; busy?: boolean }) {
  if (!rows.length) return null;
  return <section aria-label="Waiting for review" className="my-5 border-b border-[var(--color-line)] pb-4">
    <h2 className="text-lg font-bold">Waiting for review</h2>
    <p className="text-sm text-[var(--color-ink-dim)]">Transfer, card and other payments a reviewer has not approved yet.</p>
    {rows.map(row => {
      const state = row.paymentReview?.state;
      const last = row.paymentReview?.submissions.at(-1);
      return <button key={row.id} disabled={busy} onClick={() => onOpen(row)}
        className="mt-3 block w-full border-t border-[var(--color-line)] pt-3 text-left text-sm">
        <span className="flex flex-wrap justify-between gap-2">
          <span className="font-bold">{row.customerName || 'Customer not recorded'}</span>
          <span className="font-black">{fmt(last?.amountKobo ?? row.dueKobo)}</span>
        </span>
        <span className="block break-all">#{row.clientSaleId}{last ? ` · ${last.method}` : ''}{last?.submittedAt ? ` · sent ${receiptDate(last.submittedAt)} WAT` : ''}</span>
        <span className={`mt-1 inline-block rounded-full px-2 py-0.5 text-xs font-bold ${state === 'rejected' ? 'bg-red-500/15 text-[var(--color-danger)]' : 'bg-amber-500/15'}`}>
          {state ? reviewStateLabels[state] ?? state : 'Under review'}
        </span>
        {state === 'rejected' && last?.decisionReason && <span className="mt-1 block">Reason: {last.decisionReason} · tap to submit again</span>}
      </button>;
    })}
  </section>;
}

/** Open reviews that belong to this cashier. A manager's list covers the whole hub. */
export function ownOpenReviews(rows: Checkout[], cashierId?: string) {
  return rows.filter(row => !row.receipt?.cashierId || !cashierId || row.receipt.cashierId === cashierId);
}

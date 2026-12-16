'use client';

import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Camera, X } from 'lucide-react';
import { Checkout, CheckoutMode, CheckoutOptions, cancelCheckout, checkoutAttempt, confirmCheckout, createCheckout, getCheckout, submitPaymentReview } from '@/lib/checkouts';
import { fmt, toKobo } from '@/lib/money';
import { receiptDate } from '@/lib/receipt';
import { prepareReceiptPhoto } from '@/lib/receipt-photo';
import { REVIEW_METHODS, type ReviewMethod, formatCountdown, moniepointLockRemaining, reviewStateLabels, reviewSubmissionReady, submissionKey } from '@/lib/payment-review';
import { Receipt } from '@/components/receipt';
import { useTill } from '@/contexts/till-context';

const inputStyle = 'field-control mt-1 min-h-11 w-full rounded-lg border border-[var(--color-line)] px-3';
const actionStyle = 'primary-action min-h-12 w-full rounded-lg px-3 text-sm font-bold disabled:opacity-40';
const attemptLabels: Record<string, string> = {
  queued: 'Queued to send',
  pending: 'Awaiting payment',
  unknown: 'Checking with provider',
  review: 'Needs review',
  paid: 'Paid',
  failed: 'Closed',
};
const decisionLabels: Record<string, string> = { approved: 'Approved', rejected: 'Rejected', cancelled: 'Sale cancelled' };
type ManualMethod = '' | 'Cash' | ReviewMethod;

export function CheckoutModal({ cart, checkout, options, onCreated, onUpdate, onClose }: {
  cart?: Record<string, unknown>; checkout?: Checkout | null; options: CheckoutOptions;
  onCreated: (row: Checkout) => void; onUpdate: (row: Checkout) => Promise<void>; onClose: () => void;
}) {
  const { store } = useTill();
  const [initialCart] = useState(cart);
  const [row, setRow] = useState<Checkout | null>(checkout || null);
  const [mode, setMode] = useState<CheckoutMode>('full_payment');
  const [upfront, setUpfront] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [busy, setBusy] = useState(false);
  const [manual, setManual] = useState(false);
  const [method, setMethod] = useState<ManualMethod>('');
  const [account, setAccount] = useState('');
  const [reason, setReason] = useState('');
  const [reference, setReference] = useState('');
  const [received, setReceived] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [note, setNote] = useState('');
  const [photo, setPhoto] = useState<{ blob: Blob; url: string } | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [resubmit, setResubmit] = useState(false);
  const [showReceipt, setShowReceipt] = useState(false);
  const [switchTo, setSwitchTo] = useState<{ provider: 'moniepoint'; method: 'any' | 'transfer' }>();
  const [showAccount, setShowAccount] = useState('');
  const [request, setRequest] = useState<{ id: string; provider: string; method: string }>();
  const [now, setNow] = useState(() => Date.now());
  const guard = useRef(false);
  const creation = useRef<Promise<Checkout> | null>(null);
  const submission = useRef<{ id: string; base: number } | null>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const photoUrl = useRef('');
  const callback = useRef(onUpdate);
  useEffect(() => { callback.current = onUpdate; }, [onUpdate]);
  useEffect(() => () => { if (photoUrl.current) URL.revokeObjectURL(photoUrl.current); }, []);
  const total = row?.totalKobo ?? Number(initialCart?.total || 0);
  const active = row?.attempts.some(a => ['queued', 'pending', 'unknown', 'review'].includes(a.status));
  const checkoutId = row?.id, checkoutStatus = row?.status;
  const review = row?.paymentReview || null;
  const submissions = review?.submissions || [];
  const lastSubmission = submissions.at(-1);
  const underReview = row?.status === 'payment_review';
  const reviewAmount = row ? (row.dueKobo > 0 ? row.dueKobo : lastSubmission?.amountKobo ?? 0) : 0;
  const canCash = !row || row.canConfirmReceived !== false;
  const canReview = !row || row.canSubmitForReview !== false;
  const lockMs = row ? moniepointLockRemaining(row.attempts, now) : 0;
  const lockCandidate = Boolean(row?.attempts.some(a => a.provider === 'moniepoint' && ['queued', 'pending', 'unknown'].includes(a.status) && a.createdAt));

  const accept = async (next: Checkout) => { setRow(next); await callback.current(next); return next; };
  useEffect(() => {
    if (!checkoutId || (checkoutStatus && ['completed', 'cancelled'].includes(checkoutStatus))) return;
    let stopped = false;
    const timer = setInterval(() => { void getCheckout(checkoutId).then(next => { if (!stopped) { setRow(next); void callback.current(next); } }).catch(() => undefined); }, 5000);
    return () => { stopped = true; clearInterval(timer); };
  }, [checkoutId, checkoutStatus]);
  // Ticks the Moniepoint countdown while a request may still be paid on the terminal.
  useEffect(() => {
    if (!lockCandidate) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [lockCandidate]);

  const run = async (work: () => Promise<unknown>) => {
    if (guard.current) return; guard.current = true; setBusy(true);
    try { await work(); } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not update checkout'); }
    finally { guard.current = false; setBusy(false); }
  };
  const ensureCheckout = async () => {
    if (row) return row;
    if (!initialCart) throw new Error('Checkout details are unavailable');
    if (!creation.current) creation.current = createCheckout({ ...initialCart, paymentMode: mode, upfrontKobo: toKobo(Number(upfront)), dueDate });
    try { const next = await creation.current; setRow(next); onCreated(next); await callback.current(next); return next; }
    catch (error) { creation.current = null; throw error; }
  };
  const start = (provider: 'moniepoint', paymentMethod: 'any' | 'transfer', acknowledged = false) => {
    if (lockMs > 0) return;
    const retry = request?.provider === provider && request.method === paymentMethod ? request : undefined;
    if ((active || request) && !acknowledged && !retry) { setSwitchTo({ provider, method: paymentMethod }); return; }
    setSwitchTo(undefined);
    return run(async () => {
      const current = await ensureCheckout();
      const id = retry?.id || crypto.randomUUID();
      setRequest({ id, provider, method: paymentMethod });
      const next = await checkoutAttempt(current.id, {
        provider, method: paymentMethod, clientAttemptId: id,
        acknowledgeDuplicateRisk: acknowledged || Boolean(retry),
      });
      setRequest(undefined);
      await accept(next);
    });
  };
  const replacePhoto = (next: { blob: Blob; url: string } | null) => {
    if (photoUrl.current) URL.revokeObjectURL(photoUrl.current);
    photoUrl.current = next?.url || '';
    setPhoto(next);
  };
  const pickPhoto = async (file: File | undefined) => {
    if (!file) return;
    setPhotoBusy(true);
    try { const blob = await prepareReceiptPhoto(file); replacePhoto({ blob, url: URL.createObjectURL(blob) }); }
    catch (error) { toast.error(error instanceof Error ? error.message : 'Could not read this photo'); }
    finally { setPhotoBusy(false); if (photoInput.current) photoInput.current.value = ''; }
  };
  const reviewMethod = REVIEW_METHODS.includes(method as ReviewMethod) ? method as ReviewMethod : null;
  const reviewReady = Boolean(reviewMethod) && reviewSubmissionReady({ method, reference, hasPhoto: Boolean(photo) }) && !photoBusy;
  const sendForReview = () => run(async () => {
    if (!row || !reviewMethod) return;
    // The same id is reused if this exact submission is retried after a lost response.
    submission.current = submissionKey(submission.current, submissions.length, () => crypto.randomUUID());
    const next = await submitPaymentReview(row.id, {
      clientSubmissionId: submission.current.id, method: reviewMethod, amountKobo: reviewAmount, reference, note, photo: photo?.blob,
    });
    submission.current = null;
    replacePhoto(null); setReference(''); setNote(''); setMethod(''); setManual(false); setResubmit(false);
    await accept(next);
    toast.success('Sent for payment review. Print the provisional receipt for the customer.');
  });

  const reviewForm = (title: string, methods: ManualMethod[]) => <form aria-label={title} className="space-y-3 border-t border-[var(--color-line)] pt-4" onSubmit={e => { e.preventDefault(); if (reviewReady) void sendForReview(); }}>
    <h3 className="font-bold">{title}</h3>
    <label className="block text-sm">Payment method<select aria-label="Review payment method" className={inputStyle} value={method} onChange={e => setMethod(e.target.value as ManualMethod)}>
      <option value="">Choose how the customer paid</option>{methods.map(m => <option key={m} value={m}>{m}</option>)}
    </select></label>
    <ReviewFields amountKobo={reviewAmount} reference={reference} setReference={setReference} note={note} setNote={setNote}
      photo={photo} photoBusy={photoBusy} photoInput={photoInput} onPick={file => void pickPhoto(file)} onRemove={() => replacePhoto(null)} />
    <button className={actionStyle} disabled={busy || !reviewReady}>{busy ? 'Sending…' : 'Send for payment review'}</button>
  </form>;

  return <div className="modal-backdrop fixed inset-0 z-50 grid place-items-center p-4">
    <section role="dialog" aria-modal="true" aria-label="Customer checkout" className="modal-shell max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-2xl p-4">
      <header className="flex items-center justify-between"><h2 className="text-lg font-black">{row?.kind === 'repayment' ? 'Credit repayment' : 'Customer checkout'}</h2><button aria-label="Close checkout" disabled={busy} onClick={onClose} className="grid h-11 w-11 place-items-center"><X size={20} /></button></header>
      <p className="text-sm">{row?.customerName || String(initialCart?.customerName || '')}{row?.clientSaleId ? ` · #${row.clientSaleId}` : ''}</p>
      <p className="mt-3 text-2xl font-black">{fmt(total)}</p>
      {row && <p className="mt-1 text-sm">{row.status === 'completed' ? (row.paymentMode === 'full_credit' ? 'Recorded as full credit. No payment was recorded.' : 'Recorded — receipt is available in Sales.') : row.status === 'cancelled' ? 'Checkout cancelled' : underReview ? `Payment under review: ${fmt(reviewAmount)}` : `To collect now: ${fmt(row.dueKobo)}`}</p>}
      {row?.creditKobo ? <p className="text-sm">Outstanding credit: {fmt(row.creditKobo)}</p> : null}
      {review && !underReview && lastSubmission?.decision && <p role="status" className="mt-2 text-sm">
        Payment review: {decisionLabels[lastSubmission.decision] ?? lastSubmission.decision}{lastSubmission.decisionReason ? ` — ${lastSubmission.decisionReason}` : ''}
      </p>}
      {!row && <div className="mt-4 space-y-3">
        <label className="block text-sm font-bold">Payment mode<select aria-label="Payment mode" disabled={busy} className={inputStyle} value={mode} onChange={e => setMode(e.target.value as CheckoutMode)}>
          <option value="full_payment">Full payment</option><option value="partial_credit">Partial credit</option><option value="full_credit">Full credit</option>
        </select></label>
        {mode === 'partial_credit' && <label className="block text-sm font-bold">Upfront amount (₦)<input className={inputStyle} aria-label="Upfront amount" inputMode="decimal" type="number" min="0.01" step="0.01" value={upfront} onChange={e => setUpfront(e.target.value)} /></label>}
        {mode !== 'full_payment' && <label className="block text-sm font-bold">Repayment due date<input className={inputStyle} aria-label="Repayment due date" type="date" required value={dueDate} onChange={e => setDueDate(e.target.value)} /></label>}
        {mode === 'full_credit' && <button className={actionStyle} disabled={busy || !dueDate} onClick={() => void run(ensureCheckout)}>Record full-credit sale</button>}
      </div>}
      {row?.transferGraceUntil && <p role="status" className="mt-2 text-sm">The terminal timed out. Confirm a verified transfer before the checkout converts to full credit.</p>}

      {underReview && review && <section aria-label="Payment review" className="mt-4 space-y-3">
        <div className="rounded-lg border border-[var(--color-line)] p-3 text-sm">
          <p className="font-bold" role="status">{reviewStateLabels[review.state] ?? review.state}</p>
          {review.state === 'waiting' && <p className="mt-1">A reviewer is checking that the money arrived. The customer can take the goods with the provisional receipt.</p>}
          {review.state === 'deciding' && <p className="mt-1">The reviewer has decided. The till is applying it now.</p>}
          {review.state === 'rejected' && <>
            <p role="alert" className="mt-1">Reason: {lastSubmission?.decisionReason || 'No reason given'}{lastSubmission?.decidedByName ? ` (${lastSubmission.decidedByName})` : ''}</p>
            <p className="mt-1">Check the payment with the customer, then submit it again with a reference or a photo of the receipt.</p>
          </>}
          {review.error && review.state === 'waiting' && <p className="mt-1">The last decision could not be applied ({review.error}). It is waiting for review again.</p>}
        </div>
        {row.receipt && <button className={actionStyle} onClick={() => setShowReceipt(true)}>Print provisional receipt</button>}
        {review.state === 'rejected' && canReview && !resubmit && <button disabled={busy} className="min-h-11 w-full rounded-lg border border-[var(--color-line)] font-bold" onClick={() => {
          setMethod(lastSubmission?.method ?? ''); setResubmit(true);
        }}>Submit again</button>}
        {resubmit && review.state === 'rejected' && <>
          {reviewForm('Submit payment again', REVIEW_METHODS)}
          <button type="button" disabled={busy} className="min-h-11 w-full underline" onClick={() => setResubmit(false)}>Go back</button>
        </>}
        <SubmissionList submissions={submissions} />
        <button disabled={busy} className="min-h-11 w-full rounded-lg border border-[var(--color-line)]" onClick={() => void run(async () => { await accept(await getCheckout(row.id, true)); })}>Check payment status</button>
      </section>}

      {(!row || !['completed', 'cancelled', 'payment_review'].includes(row.status)) && mode !== 'full_credit' && <div className="mt-4 space-y-3">
        {switchTo && <div role="alert" className="space-y-2 rounded-lg border border-[var(--color-line)] p-3 text-sm">
          <p>The earlier payment may still go through. Sending another request could charge the customer twice.</p>
          <button disabled={busy || lockMs > 0} className={actionStyle} onClick={() => void start(switchTo.provider, switchTo.method, true)}>Send another payment request</button>
          <button className="min-h-11 underline" onClick={() => setSwitchTo(undefined)}>Keep existing request</button>
        </div>}
        <fieldset disabled={busy || (!row && mode === 'partial_credit' && (!dueDate || !(Number(upfront) > 0)))} className="space-y-2 disabled:opacity-50">
          <button disabled={!options.methods.find(m => m.id === 'moniepoint')?.available || lockMs > 0} className={actionStyle} onClick={() => void start('moniepoint', 'any')}>Pay with Moniepoint</button>
          {lockMs > 0 && <p role="status" className="text-sm">Waiting for the customer to pay on the terminal · {formatCountdown(lockMs)}</p>}
          {!options.methods.find(m => m.id === 'moniepoint')?.available && <p className="text-sm">{options.methods.find(m => m.id === 'moniepoint')?.reason || 'No Moniepoint terminal configured for this till.'}</p>}
        </fieldset>
        <p className="text-xs text-[var(--color-ink-dim)]">Paid another way? Cash is confirmed here. Transfer, card and other payments go to a reviewer.</p>
        <button disabled={busy} className={actionStyle} onClick={() => void run(async () => { const next = await ensureCheckout(); setReceived(String(next.dueKobo / 100)); setManual(true); })}>Confirm payment received</button>
        {row?.attempts.map(attempt => <section key={attempt.id} className="rounded-lg border border-[var(--color-line)] p-3 text-sm">
          <p className="font-bold">{attempt.provider === 'moniepoint' ? 'Moniepoint' : 'Squad'} · {attempt.method === 'any' ? 'Choose on terminal · ' : `${attempt.method} · `} <span role="status">{attemptLabels[attempt.status] ?? attempt.status}</span></p>
          <Reference label="Merchant reference" value={attempt.reference} />
          {attempt.providerReference && <Reference label="Moniepoint transaction reference" value={attempt.providerReference} />}
          {attempt.providerPaidAt && <p>Provider payment time: {new Date(attempt.providerPaidAt).toLocaleString('en-NG', { timeZone: 'Africa/Lagos' })}</p>}
          {attempt.status === 'queued' && <p className="mt-2">Keep this reference. The request will send when the payment worker is available.</p>}
          {attempt.status === 'pending' && !attempt.instructions && <p className="mt-2">
            {attempt.provider === 'moniepoint' ? 'Check the assigned Moniepoint terminal for the payment prompt.' : 'Waiting for the transfer account details.'}
          </p>}
          {attempt.reviewReason && <p role="status" className="mt-2">{attempt.reviewReason}</p>}
          {attempt.instructions && <div className="mt-2 space-y-2">
            <p>Amount to transfer: {fmt(attempt.payableKobo || 0)}</p><p>Provider charges: {fmt(attempt.feeKobo || 0)}</p>
            {showAccount === attempt.id ? <><p>{attempt.instructions.bankName}</p><p>{attempt.instructions.accountName}</p><p className="font-mono font-bold">{attempt.instructions.accountNumber}</p></> : <button className="min-h-11 underline" onClick={() => setShowAccount(attempt.id)}>Accept total and show account</button>}
          </div>}
        </section>)}
        {manual && row && <div className="space-y-3 border-t border-[var(--color-line)] pt-4">
          <label className="block text-sm font-bold">How did the customer pay?<select aria-label="Actual method" className={inputStyle} value={method} onChange={e => setMethod(e.target.value as ManualMethod)}>
            <option value="">Choose a payment method</option>
            {canCash && <option value="Cash">Cash</option>}
            {canReview && REVIEW_METHODS.map(m => <option key={m} value={m}>{m}</option>)}
          </select></label>
          {!canReview && <p className="text-sm">This checkout cannot be sent for payment review.</p>}
          {method === 'Cash' && <form aria-label="Confirm cash received" className="space-y-3" onSubmit={e => { e.preventDefault(); void run(async () => { await accept(await confirmCheckout(row.id, { amountKobo: toKobo(Number(received)), actualMethod: 'Cash', account, reason, confirmed })); setManual(false); }); }}>
            <label className="block text-sm">Amount received (₦)<input aria-label="Amount received" className={inputStyle} type="number" step="0.01" required value={received} onChange={e => setReceived(e.target.value)} /></label>
            <label className="block text-sm">Where is the cash?<input aria-label="Receiving account" className={inputStyle} required placeholder="Cash drawer" value={account} onChange={e => setAccount(e.target.value)} /></label>
            <label className="block text-sm">Reason for manual confirmation<textarea aria-label="Confirmation reason" className={inputStyle} required value={reason} onChange={e => setReason(e.target.value)} /></label>
            <label className="block text-sm"><input type="checkbox" required checked={confirmed} onChange={e => setConfirmed(e.target.checked)} /> I have counted the full {fmt(row.dueKobo)} in cash.</label>
            <button className={actionStyle} disabled={busy || !confirmed}>Confirm received payment</button>
          </form>}
          {reviewMethod && <>
            <p className="text-sm">The till cannot check {reviewMethod.toLowerCase()} payments itself. A reviewer checks the money arrived; the customer can leave with a provisional receipt.</p>
            {reviewForm('Send for payment review', REVIEW_METHODS)}
          </>}
          <button type="button" disabled={busy} className="min-h-11 w-full underline" onClick={() => { setManual(false); setMethod(''); }}>Go back</button>
        </div>}
        {row && <><button disabled={busy} className="min-h-11 w-full rounded-lg border border-[var(--color-line)]" onClick={() => void run(async () => { await accept(await getCheckout(row.id, true)); })}>Check payment status</button>
          <button disabled={busy} className="min-h-11 w-full underline" onClick={() => void run(async () => { await accept(await cancelCheckout(row.id)); })}>Cancel checkout</button></>}
      </div>}
      <button disabled={busy} className="mt-3 min-h-11 w-full underline" onClick={onClose}>{row?.status === 'completed' || underReview ? 'Close' : 'Back to till'}</button>
    </section>
    {showReceipt && row?.receipt && <Receipt floating sale={row.receipt} backLabel="Back to checkout"
      store={row.receipt.origin || { storeName: store?.storeName, deviceLabel: store?.deviceLabel, receiptFooter: store?.receiptFooter, taxLabel: store?.taxLabel, taxInclusive: store?.taxInclusive }}
      onClose={() => setShowReceipt(false)} />}
  </div>;
}

function ReviewFields({ amountKobo, reference, setReference, note, setNote, photo, photoBusy, photoInput, onPick, onRemove }: {
  amountKobo: number; reference: string; setReference: (value: string) => void; note: string; setNote: (value: string) => void;
  photo: { blob: Blob; url: string } | null; photoBusy: boolean; photoInput: React.RefObject<HTMLInputElement | null>;
  onPick: (file: File | undefined) => void; onRemove: () => void;
}) {
  return <>
    <p className="text-sm">Amount: <span className="font-bold">{fmt(amountKobo)}</span> (the amount due now)</p>
    <label className="block text-sm">Payment reference (optional)<input aria-label="Payment reference" className={inputStyle} autoComplete="off" value={reference} onChange={e => setReference(e.target.value)} /></label>
    <div className="text-sm">
      <p>Photo of the receipt (optional)</p>
      <input ref={photoInput} aria-label="Receipt photo" type="file" accept="image/*" capture="environment" className="sr-only" onChange={e => onPick(e.target.files?.[0])} />
      {photo ? <div className="mt-1 space-y-2">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={photo.url} alt="Receipt photo preview" className="max-h-56 w-full rounded-lg border border-[var(--color-line)] object-contain" />
        <div className="grid grid-cols-2 gap-2">
          <button type="button" disabled={photoBusy} className="min-h-11 rounded-lg border border-[var(--color-line)]" onClick={() => photoInput.current?.click()}>Retake photo</button>
          <button type="button" disabled={photoBusy} className="min-h-11 rounded-lg border border-[var(--color-line)]" onClick={onRemove}>Remove photo</button>
        </div>
      </div> : <button type="button" disabled={photoBusy} className="mt-1 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-[var(--color-line)]" onClick={() => photoInput.current?.click()}>
        <Camera size={16} />{photoBusy ? 'Preparing photo…' : 'Take photo of receipt'}
      </button>}
    </div>
    <label className="block text-sm">Note for the reviewer (optional)<textarea aria-label="Note for the reviewer" className={inputStyle} value={note} onChange={e => setNote(e.target.value)} /></label>
    {!reference.trim() && !photo && <p className="text-xs text-[var(--color-ink-dim)]">Add the payment reference, a photo of the receipt, or both.</p>}
  </>;
}

function SubmissionList({ submissions }: { submissions: NonNullable<Checkout['paymentReview']>['submissions'] }) {
  if (!submissions.length) return null;
  return <section aria-label="Review submissions" className="space-y-2 text-sm">
    <h3 className="font-bold">Submissions</h3>
    {[...submissions].reverse().map(item => <article key={item.id} className="rounded-lg border border-[var(--color-line)] p-3">
      <p className="font-bold">{item.method} · {fmt(item.amountKobo)}</p>
      {item.reference && <p className="break-all">Reference: {item.reference}</p>}
      <p>{item.hasPhoto ? 'Receipt photo attached' : 'No photo'}</p>
      {item.note && <p>Note: {item.note}</p>}
      <p className="text-xs text-[var(--color-ink-dim)]">Sent {receiptDate(item.submittedAt)} WAT{item.submittedByName ? ` by ${item.submittedByName}` : ''}</p>
      <p className="mt-1">{item.decision ? `${decisionLabels[item.decision] ?? item.decision}${item.decisionReason ? `: ${item.decisionReason}` : ''}${item.decidedByName ? ` (${item.decidedByName})` : ''}` : 'Not decided yet'}</p>
    </article>)}
  </section>;
}

function Reference({ label, value }: { label: string; value: string }) {
  return <div className="flex items-center justify-between gap-2 text-xs">
    <p className="break-all">{label}: {value}</p>
    <button type="button" className="min-h-11 underline" aria-label={'Copy ' + label}
      onClick={() => void navigator.clipboard.writeText(value).then(() => toast.success('Reference copied'), () => toast.error('Could not copy the reference'))}>Copy</button>
  </div>;
}

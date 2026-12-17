import type { PosSale } from './types';
import { getJson, sendForm, sendJson } from './remote';
import type { ReviewMethod, ReviewState } from './payment-review';

export type CheckoutMode = 'full_payment' | 'partial_credit' | 'full_credit';
export type CheckoutOptions = { methods: Array<{ id: 'moniepoint' | 'manual'; name: string; available: boolean; reason?: string | null }> };
export type CheckoutAttempt = { id: string; clientAttemptId: string; reference: string; provider: 'moniepoint' | 'squad'; method: string;
  providerReference?: string; providerPaidAt?: string; createdAt?: string;
  status: string; amountKobo: number; payableKobo: number | null; feeKobo: number | null; reviewReason: string | null;
  instructions: { bankName: string; accountName: string; accountNumber: string } | null };
export type PaymentReviewSubmission = { id: string; method: ReviewMethod; amountKobo: number; reference?: string | null; note?: string | null;
  hasPhoto: boolean; submittedAt: string; submittedByName?: string | null;
  decision?: 'approved' | 'rejected' | 'cancelled' | null; decisionReason?: string | null; decidedAt?: string | null; decidedByName?: string | null };
export type PaymentReview = { state: ReviewState; error?: string | null; submissions: PaymentReviewSubmission[] };
export type Checkout = { id: string; clientSaleId: string; kind: 'sale' | 'repayment'; customerId: string; customerName: string;
  status: 'awaiting' | 'completed' | 'cancelled' | 'review' | 'payment_review'; paymentMode: CheckoutMode; totalKobo: number; dueKobo: number; creditKobo: number;
  transferGraceUntil?: string | null; dueDate?: string; receipt: PosSale | null; attempts: CheckoutAttempt[];
  /** Cash only: other methods go to payment review. */
  canConfirmReceived: boolean; canSubmitForReview?: boolean; paymentReview?: PaymentReview | null;
  reviewReason: string | null; createdAt: string };
export type CustomerCredit = { id: string; saleReference: string; amountKobo: number; dueDate: string; status: string };

export async function checkoutOptions() {
  const options = await getJson<CheckoutOptions>('/pos/checkouts/options', true);
  if (!Array.isArray(options.methods)) throw new Error('Checkout settings are unavailable. Retry to reload them.');
  return options;
}
const pendingKey = (deviceId: unknown) => `pos.pendingCheckout.${deviceId}`;
/** The saved request of a checkout whose result never reached this till, or null. */
export function pendingCheckout(deviceId: string): Record<string, unknown> | null {
  try { return JSON.parse(sessionStorage.getItem(pendingKey(deviceId)) || 'null'); } catch { return null; }
}
/**
 * Resends that saved request. The server matches its clientSaleId, so this returns the
 * checkout it already made (and the stock it already holds) instead of making a second one.
 * Needs no price check: the held stock is what makes the price check fail.
 */
export async function recoverPendingCheckout(deviceId: string) {
  const saved = pendingCheckout(deviceId);
  return saved ? createCheckout(saved) : null;
}
export async function createCheckout(input: Record<string, unknown>) {
  const key = pendingKey(input.deviceId);
  let saved: Record<string, unknown> | null = null;
  try { saved = JSON.parse(sessionStorage.getItem(key) || 'null'); } catch { /* Ignore malformed local drafts. */ }
  if (saved && JSON.stringify({ customer: saved.customerId, lines: saved.lines, mode: saved.paymentMode, upfront: saved.upfrontKobo, dueDate: saved.dueDate }) !==
    JSON.stringify({ customer: input.customerId, lines: input.lines, mode: input.paymentMode, upfront: input.upfrontKobo, dueDate: input.dueDate })) {
    throw new Error('An earlier checkout has an unknown result. Retry its original customer, cart and payment mode to recover it before starting a different checkout. You can inspect it in Checkouts.');
  }
  const payload = saved || input;
  sessionStorage.setItem(key, JSON.stringify(payload));
  try {
    const row = await sendJson<Checkout>('/pos/checkouts', 'POST', payload);
    sessionStorage.removeItem(key); return row;
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status && status >= 400 && status < 500) sessionStorage.removeItem(key);
    throw error;
  }
}
export const getCheckout = (id: string, refresh = false) => getJson<Checkout>(`/pos/checkouts/${encodeURIComponent(id)}${refresh ? '?refresh=1' : ''}`, true);
export const checkoutAttempt = (id: string, input: Record<string, unknown>) => sendJson<Checkout>(`/pos/checkouts/${encodeURIComponent(id)}/payment-attempts`, 'POST', input);
export const confirmCheckout = (id: string, input: Record<string, unknown>) => sendJson<Checkout>(`/pos/checkouts/${encodeURIComponent(id)}/confirm-received`, 'POST', input);
export type PaymentReviewInput = { clientSubmissionId: string; method: ReviewMethod; amountKobo: number; reference?: string; note?: string; photo?: Blob | null };
/** Sends a transfer, card or other payment for review. Repeating a clientSubmissionId returns the checkout unchanged. */
export function submitPaymentReview(id: string, input: PaymentReviewInput) {
  const form = new FormData();
  form.set('clientSubmissionId', input.clientSubmissionId);
  form.set('method', input.method);
  form.set('amountKobo', String(input.amountKobo));
  if (input.reference?.trim()) form.set('reference', input.reference.trim());
  if (input.note?.trim()) form.set('note', input.note.trim());
  if (input.photo) form.set('photo', input.photo, `receipt.${input.photo.type === 'image/png' ? 'png' : input.photo.type === 'image/webp' ? 'webp' : 'jpg'}`);
  return sendForm<Checkout>(`/pos/checkouts/${encodeURIComponent(id)}/payment-review`, form);
}
/** Checkouts waiting for review, being applied, or rejected. A cashier gets their own; a manager the whole hub. */
export const openPaymentReviews = () => getJson<{ data: Checkout[] }>('/pos/checkouts?paymentReview=open', true);
export const cancelCheckout = (id: string) => sendJson<Checkout>(`/pos/checkouts/${encodeURIComponent(id)}/cancel`, 'POST', {});
export const listCheckouts = (before?: string) => getJson<{ data: Checkout[]; nextCursor: string | null }>(`/pos/checkouts${before ? '?before=' + encodeURIComponent(before) : ''}`, true);
export const customerCredits = (id: string) => getJson<{ data: CustomerCredit[] }>(`/pos/customers/${encodeURIComponent(id)}/credits`, true);
export const createRepayment = (input: Record<string, unknown>) => sendJson<Checkout>('/pos/credit-collections', 'POST', input);
export type CompletedCheckout = { id: string; clientSaleId: string; kind: 'sale' | 'repayment'; status: 'completed'; receipt: PosSale | null; confirmedAt: string };
/** Receipts completed at or after `since` (server time, oldest first). */
export const completedCheckoutsSince = (since: string) => getJson<{ data: CompletedCheckout[]; hasMore: boolean }>(`/pos/checkouts?completedSince=${encodeURIComponent(since)}`, true);
export const checkoutReviews = () => getJson<{ data: Array<{ id: string; provider: string; reference: string; amountKobo: number; reason: string }> }>('/pos/checkouts/reviews', true);


export type TransferReminder = { id: string; reference: string; customerName: string; totalKobo: number };
export const claimTransferReminder = () => sendJson<{ data: TransferReminder | null }>('/pos/checkouts/transfer-reminders/claim', 'POST', {});
export const snoozeTransferReminder = (id: string) => sendJson('/pos/checkouts/' + encodeURIComponent(id) + '/transfer-reminder/snooze', 'POST', {});
/** Confirm the transfer arrived. Voiding the sale is done in the CRM. */
export const resolveTransferCredit = (id: string, input: { action: 'confirm'; confirmed: true; account: string; externalReference: string; shiftId?: string }) => sendJson('/pos/checkouts/' + encodeURIComponent(id) + '/transfer-credit/resolve', 'POST', input);

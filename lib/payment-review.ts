/**
 * Payment review on the till (see crm-pos-be docs/payment-review.md).
 * Pure helpers only, so the node unit tests can load this file without the browser.
 */

export type ReviewMethod = 'Transfer' | 'Card' | 'Other';
export const REVIEW_METHODS: ReviewMethod[] = ['Transfer', 'Card', 'Other'];
export type ReviewState = 'waiting' | 'deciding' | 'rejected' | 'approved' | 'cancelled';

/** How long a Moniepoint request blocks another one (contract: "Moniepoint button lock"). */
export const MONIEPOINT_LOCK_MS = 5 * 60_000;
const LOCKING = ['queued', 'pending', 'unknown'];

/** Milliseconds left before another Moniepoint request is allowed; 0 when it is allowed now. */
export function moniepointLockRemaining(
  attempts: Array<{ provider: string; status: string; createdAt?: string | null }>,
  now: number,
): number {
  let remaining = 0;
  for (const attempt of attempts) {
    if (attempt.provider !== 'moniepoint' || !LOCKING.includes(attempt.status) || !attempt.createdAt) continue;
    const created = Date.parse(attempt.createdAt);
    if (!Number.isFinite(created)) continue;
    // A till clock behind the server must not stretch the lock past five minutes.
    remaining = Math.max(remaining, Math.min(MONIEPOINT_LOCK_MS, created + MONIEPOINT_LOCK_MS - now));
  }
  return Math.max(0, remaining);
}

/** "4:12" for a countdown. Rounds up so it never shows 0:00 while still locked. */
export function formatCountdown(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export const reviewStateLabels: Record<ReviewState, string> = {
  waiting: 'Waiting for review',
  deciding: 'Applying the reviewer’s decision…',
  rejected: 'Rejected',
  approved: 'Approved',
  cancelled: 'Sale cancelled',
};

/** Every submission needs a reference or a photo, or both. */
export function reviewSubmissionReady(input: { method: string; reference: string; hasPhoto: boolean }): boolean {
  return REVIEW_METHODS.includes(input.method as ReviewMethod) && (input.reference.trim().length > 0 || input.hasPhoto);
}

/** Size that fits inside `max` on its longest side, keeping the aspect ratio. Never enlarges. */
export function fitWithin(width: number, height: number, max: number): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height, 1));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** The backend accepts these photo types up to 5 MB. */
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/**
 * Keeps one clientSubmissionId per submission, so retrying the same submission after a
 * lost response cannot record it twice. Once a submission lands (the checkout shows one
 * more submission), the next submit gets a new id.
 */
export function submissionKey(
  current: { id: string; base: number } | null,
  submissionCount: number,
  newId: () => string,
): { id: string; base: number } {
  return current && current.base === submissionCount ? current : { id: newId(), base: submissionCount };
}

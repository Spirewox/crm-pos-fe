/**
 * Browser push (VAPID) for till notices, so a till gets a system notification
 * with the app closed. The permission prompt is only ever shown from a click
 * (see components/push-toggle.tsx). Keys come from GET /pos/push/key: POS uses
 * its own VAPID pair, not the Sales OS one.
 */
import { getJson, getPinToken, sendJson } from './remote';

export type PushState = 'unsupported' | 'unavailable' | 'denied' | 'off' | 'on';

export function pushSupported() {
  return typeof window !== 'undefined' && window.isSecureContext && 'serviceWorker' in navigator &&
    'PushManager' in window && 'Notification' in window;
}

function keyBytes(base64: string) {
  const padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function sameKey(sub: PushSubscription, key: Uint8Array) {
  const current = sub.options.applicationServerKey;
  if (!current) return false;
  const bytes = new Uint8Array(current);
  return bytes.length === key.length && bytes.every((value, i) => value === key[i]);
}

async function serverKey() {
  const res = await getJson<{ enabled: boolean; publicKey: string | null }>('/pos/push/key');
  return res.enabled && res.publicKey ? res.publicKey : null;
}

async function registration() {
  return navigator.serviceWorker.ready;
}

export async function pushState(): Promise<PushState> {
  if (!pushSupported()) return 'unsupported';
  if (!(await serverKey().catch(() => null))) return 'unavailable';
  if (Notification.permission === 'denied') return 'denied';
  if (Notification.permission !== 'granted') return 'off';
  const sub = await (await registration()).pushManager.getSubscription();
  return sub ? 'on' : 'off';
}

/** Saves this browser's subscription for the signed-in cashier and till. */
async function save(sub: PushSubscription) {
  const { endpoint, keys } = sub.toJSON();
  await sendJson('/pos/push/subscribe', 'POST', { endpoint, keys });
}

/** Call only from a click: it shows the browser's permission prompt. */
export async function enablePush(): Promise<PushState> {
  if (!pushSupported()) return 'unsupported';
  const key = await serverKey();
  if (!key) return 'unavailable';
  const permission = await Notification.requestPermission();
  if (permission === 'denied') return 'denied';
  if (permission !== 'granted') return 'off';
  const applicationServerKey = keyBytes(key);
  const reg = await registration();
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub, applicationServerKey)) {
    await sub.unsubscribe().catch(() => false);
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
  await save(sub);
  return 'on';
}

export async function disablePush(): Promise<PushState> {
  if (!pushSupported()) return 'unsupported';
  const sub = await (await registration()).pushManager.getSubscription();
  if (sub) {
    await sendJson('/pos/push/unsubscribe', 'POST', { endpoint: sub.endpoint }).catch(() => undefined);
    await sub.unsubscribe().catch(() => false);
  }
  return 'off';
}

/**
 * Re-binds an existing subscription to whoever is signed in now, so personal
 * notices follow the cashier on a shared till. Never prompts.
 */
export async function syncPush() {
  if (!pushSupported() || Notification.permission !== 'granted' || !getPinToken()) return;
  const sub = await (await registration()).pushManager.getSubscription();
  if (!sub) return;
  const key = await serverKey();
  if (!key) return;
  if (!sameKey(sub, keyBytes(key))) {
    // The POS VAPID pair changed: the old subscription can no longer be used.
    await sub.unsubscribe().catch(() => false);
    const fresh = await (await registration()).pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
    await save(fresh);
    return;
  }
  await save(sub);
}

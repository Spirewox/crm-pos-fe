'use client';

/**
 * Landing page for installing the Android POS app (crm-pos-mobile) on a store's
 * terminal. The download link isn't built in: it comes from crm-pos-be's
 * GET /pos/app/android, which reads POS_ANDROID_UPDATE_URL and
 * POS_ANDROID_LATEST_VERSION_CODE. Publishing a new build is then a backend
 * setting, not a web deploy, and the app's own "update available" note points
 * at the same link.
 */
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Download, LoaderCircle, RefreshCw, ShieldCheck, Smartphone, WifiOff } from 'lucide-react';
import { SalesOsBrand } from '@/components/brand';
import { ThemeToggle } from '@/components/theme-provider';
import { fetchAndroidApp, type AndroidAppRelease } from '@/lib/remote';

type State =
  | { kind: 'loading' }
  | { kind: 'ready'; release: AndroidAppRelease & { updateUrl: string } }
  | { kind: 'unpublished' }
  | { kind: 'error' };

const STEPS = [
  { title: 'Download on the terminal', body: 'Open this page on the store’s Android terminal and tap Download.' },
  { title: 'Allow the install', body: 'If Android asks, allow installs from your browser, then tap Install.' },
  { title: 'Register the till', body: 'Open SalesOS POS and enter a registration code from the CRM.' },
];

export default function DownloadPage() {
  const [state, setState] = useState<State>({ kind: 'loading' });

  const fetchRelease = useCallback(
    () =>
      fetchAndroidApp().then(
        (release) => setState(release.updateUrl ? { kind: 'ready', release: { ...release, updateUrl: release.updateUrl } } : { kind: 'unpublished' }),
        () => setState({ kind: 'error' }),
      ),
    [],
  );

  useEffect(() => {
    void fetchRelease();
  }, [fetchRelease]);

  const load = () => {
    setState({ kind: 'loading' });
    void fetchRelease();
  };

  return (
    <main className="pos-shell relative grid min-h-[100dvh] place-items-center p-4 pt-16 sm:p-8">
      <div className="absolute right-4 top-4 sm:right-8 sm:top-8"><ThemeToggle /></div>
      <div className="w-full max-w-md">
        <div aria-busy={state.kind === 'loading'} className="modal-shell rounded-[16px] p-5 sm:p-7">
          <SalesOsBrand compact />
          <p className="mt-6 inline-flex items-center gap-1.5 rounded-full border border-[var(--color-brand-border)] bg-[var(--color-soft-brand)] px-2.5 py-1 text-[11px] font-black uppercase tracking-[0.12em] text-[var(--color-brand)]">
            <Smartphone aria-hidden="true" className="h-3.5 w-3.5" />
            Android app
          </p>
          <h1 className="mt-3 text-2xl font-black tracking-[-0.03em]">Get SalesOS POS on your terminal</h1>
          <p className="mt-2 text-sm leading-6 text-[var(--color-ink-dim)]">
            The till app for your store’s Android terminal. Selling, shifts and offline sales work the same as the web till.
          </p>

          <div className="mt-5" role="status" aria-live="polite">
            {state.kind === 'loading' && (
              <div className="primary-action inline-flex h-14 w-full items-center justify-center gap-2 rounded-[11px] text-base font-black" aria-disabled="true">
                <LoaderCircle aria-hidden="true" className="h-5 w-5 motion-safe:animate-spin" />
                Finding the latest version…
              </div>
            )}

            {state.kind === 'ready' && (
              <>
                <a
                  href={state.release.updateUrl}
                  rel="noopener"
                  className="primary-action inline-flex h-14 w-full items-center justify-center gap-2 rounded-[11px] text-base font-black"
                >
                  <Download aria-hidden="true" className="h-5 w-5" />
                  Download for Android
                </a>
                <p className="mt-2 text-center text-xs text-[var(--color-ink-dim)]">
                  {state.release.latestVersionCode ? `Build ${state.release.latestVersionCode} · ` : ''}Android 9 or later
                </p>
              </>
            )}

            {state.kind === 'unpublished' && (
              <div className="rounded-[12px] border border-[var(--color-line)] bg-[var(--color-surface-2)] p-4">
                <p className="text-sm font-bold">The app isn’t published yet</p>
                <p className="mt-1 text-sm leading-5 text-[var(--color-ink-dim)]">Ask your administrator for the download link, or use the web till for now.</p>
              </div>
            )}

            {state.kind === 'error' && (
              <div className="rounded-[12px] border border-[var(--color-line)] bg-[var(--color-surface-2)] p-4">
                <p className="inline-flex items-center gap-2 text-sm font-bold">
                  <WifiOff aria-hidden="true" className="h-4 w-4 text-[var(--color-warn)]" />
                  Couldn’t reach SalesOS
                </p>
                <p className="mt-1 text-sm leading-5 text-[var(--color-ink-dim)]">Check the internet connection and try again.</p>
                <button
                  type="button"
                  onClick={load}
                  className="secondary-action mt-3 inline-flex h-11 items-center gap-2 rounded-[11px] px-4 text-sm font-black"
                >
                  <RefreshCw aria-hidden="true" className="h-4 w-4" />
                  Try again
                </button>
              </div>
            )}
          </div>

          <ol className="mt-6 space-y-3 border-t border-[var(--color-line)] pt-5">
            {STEPS.map((step, index) => (
              <li key={step.title} className="flex gap-3">
                <span aria-hidden="true" className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-[var(--color-soft-brand)] text-sm font-black tabular-nums text-[var(--color-brand)]">
                  {index + 1}
                </span>
                <span>
                  <span className="block text-sm font-bold">{step.title}</span>
                  <span className="mt-0.5 block text-sm leading-5 text-[var(--color-ink-dim)]">{step.body}</span>
                </span>
              </li>
            ))}
          </ol>

          <p className="mt-5 flex items-start gap-2 text-xs leading-5 text-[var(--color-ink-dim)]">
            <ShieldCheck aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-brand)]" />
            No Google account needed. Each till is tied to its terminal with a key only that device holds.
          </p>
        </div>
        <p className="mt-4 text-center text-sm text-[var(--color-ink-dim)]">
          On a computer?{' '}
          <Link href="/login" className="font-bold text-[var(--color-brand)] underline-offset-4 hover:underline">Use the web till</Link>
        </p>
      </div>
    </main>
  );
}

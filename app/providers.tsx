'use client';

import { TransferReminderPrompt } from '@/components/transfer-reminder-prompt';
import { PaymentReviewAlert } from '@/components/payment-review-alert';
import { ThemeProvider } from '@/components/theme-provider';
import { TillProvider } from '@/contexts/till-context';
import { LiveTillProvider } from '@/contexts/live-till-context';

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider>
      <TillProvider><LiveTillProvider>{children}<TransferReminderPrompt /><PaymentReviewAlert /></LiveTillProvider></TillProvider>
    </ThemeProvider>
  );
}

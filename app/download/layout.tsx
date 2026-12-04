import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Download the Android app | SalesOS POS',
  description: 'Install the SalesOS POS till app on your store’s Android terminal.',
};

export default function DownloadLayout({ children }: { children: React.ReactNode }) {
  return children;
}

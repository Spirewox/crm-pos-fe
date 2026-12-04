import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // The service worker must be served from the root scope to control the whole app.
  async headers() {
    return [
      {
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          { key: 'Service-Worker-Allowed', value: '/' },
        ],
      },
      {
        // Lets the Android POS app (crm-pos-mobile) use this site's till passkeys.
        source: '/.well-known/assetlinks.json',
        headers: [{ key: 'Content-Type', value: 'application/json' }],
      },
    ];
  },
};

export default nextConfig;

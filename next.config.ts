import type { NextConfig } from 'next';

const IMMUTABLE_ASSET_HEADERS = [
  { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
];

const config: NextConfig = {
  // Demo browser tests must not reuse a production Webpack/type artifact.
  distDir: process.env.CLINICBOOK_NEXT_DIST_DIR ?? '.next',
  typescript: { tsconfigPath: process.env.CLINICBOOK_NEXT_TSCONFIG ?? 'tsconfig.json' },
  serverExternalPackages: ['better-sqlite3'],
  poweredByHeader: false,
  devIndicators: false,
  images: {
    formats: ['image/avif', 'image/webp'],
    minimumCacheTTL: 2_592_000,
  },
  async headers() {
    return [
      { source: '/fonts/:path*', headers: IMMUTABLE_ASSET_HEADERS },
      { source: '/images/:path*', headers: IMMUTABLE_ASSET_HEADERS },
    ];
  },
};

export default config;

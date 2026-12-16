import bundleAnalyzer from '@next/bundle-analyzer';
import { createMDX } from 'fumadocs-mdx/next';
import createNextIntlPlugin from 'next-intl/plugin';

const withMDX = createMDX();

const withBundleAnalyzer = bundleAnalyzer({
  enabled: process.env.ANALYZE === 'true',
});

const withNextIntl = createNextIntlPlugin({
  requestConfig: './src/core/i18n/request.ts',
});

/**
 * Build an explicit allowlist of remote image hostnames to prevent Next.js
 * `/_next/image` from being abused as an open image proxy (`hostname: '*'`).
 * Additional deployment-specific CDN/storage domains can be provided via
 * R2_DOMAIN, S3_DOMAIN, NEXT_PUBLIC_APP_URL, NEXT_PUBLIC_APP_LOGO,
 * NEXT_PUBLIC_APP_PREVIEW_IMAGE, or comma-separated NEXT_PUBLIC_IMAGE_DOMAINS.
 */
function buildRemotePatterns() {
  const hostnames = new Set([
    'aisvggenerator.app',
    '*.aisvggenerator.app',
    '*.r2.dev',
    'lh3.googleusercontent.com',
    'avatars.githubusercontent.com',
  ]);

  const urlEnvCandidates = [
    process.env.NEXT_PUBLIC_APP_URL,
    process.env.NEXT_PUBLIC_APP_LOGO,
    process.env.NEXT_PUBLIC_APP_PREVIEW_IMAGE,
    process.env.R2_DOMAIN,
    process.env.S3_DOMAIN,
  ];

  for (const candidate of urlEnvCandidates) {
    if (!candidate || !candidate.startsWith('https://')) continue;
    try {
      const { hostname } = new URL(candidate);
      if (hostname && hostname !== '*' && hostname.includes('.')) {
        hostnames.add(hostname.toLowerCase());
      }
    } catch {
      // Ignore malformed URL env values
    }
  }

  if (process.env.NEXT_PUBLIC_IMAGE_DOMAINS) {
    for (const raw of process.env.NEXT_PUBLIC_IMAGE_DOMAINS.split(',')) {
      const hostname = raw.trim().toLowerCase();
      if (
        hostname &&
        hostname !== '*' &&
        hostname !== '**' &&
        /^[a-z0-9.*-]+$/.test(hostname) &&
        hostname.includes('.')
      ) {
        hostnames.add(hostname);
      }
    }
  }

  return Array.from(hostnames).map((hostname) => ({
    protocol: 'https',
    hostname,
  }));
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: process.env.VERCEL ? undefined : 'standalone',
  reactStrictMode: false,
  pageExtensions: ['ts', 'tsx', 'js', 'jsx', 'md', 'mdx'],
  images: {
    imageSizes: [16, 32, 48, 64, 96, 128, 256, 384],
    deviceSizes: [640, 750, 828, 1080, 1200, 1920, 2048, 3840],
    qualities: [60, 70, 75],
    remotePatterns: buildRemotePatterns(),
  },
  async redirects() {
    return [];
  },
  async headers() {
    return [
      {
        source: '/imgs/:path*',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=31536000, immutable',
          },
        ],
      },
      {
        source: '/:path*',
        headers: [
          {
            // Allow OAuth popups to retain window.opener after cross-origin navigation
            key: 'Cross-Origin-Opener-Policy',
            value: 'same-origin-allow-popups',
          },
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
          {
            key: 'X-Frame-Options',
            value: 'SAMEORIGIN',
          },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=()',
          },
          ...(process.env.NODE_ENV === 'production'
            ? [
                {
                  key: 'Strict-Transport-Security',
                  value: 'max-age=31536000; includeSubDomains',
                },
              ]
            : []),
        ],
      },
    ];
  },
  turbopack: {
    resolveAlias: {
      // fs: {
      //   browser: './empty.ts', // We recommend to fix code imports before using this method
      // },
    },
  },
  experimental: {
    turbopackFileSystemCacheForDev: true,
    // Disable mdxRs for Vercel deployment compatibility with fumadocs-mdx
    ...(process.env.VERCEL ? {} : { mdxRs: true }),
  },
  reactCompiler: true,
};

export default withBundleAnalyzer(withNextIntl(withMDX(nextConfig)));

import type { Metadata } from 'next';
import { AppProvider } from '@/components/app-provider';
import { DirectionProvider } from '@radix-ui/react-direction';
import { fetchAppData } from '@/lib/services/app-data-service';
import './globals.css';

function resolveMetadataBase(): URL {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured) {
    try {
      return new URL(configured);
    } catch {
      // Fallback below
    }
  }
  return new URL('https://clinicbook.local');
}

export const metadata: Metadata = {
  metadataBase: resolveMetadataBase(),
  title: {
    default: 'ClinicBook | رعاية أقرب. حياة أفضل.',
    template: '%s | ClinicBook',
  },
  description: 'منصة عربية لحجز المواعيد الطبية وإدارة العيادات والمراكز الصحية بوضوح وموثوقية.',
  icons: {
    icon: [
      { url: '/icon.svg', type: 'image/svg+xml' },
      { url: '/favicon.ico', sizes: '32x32' },
    ],
  },
  openGraph: {
    type: 'website',
    locale: 'ar_SY',
    siteName: 'ClinicBook',
    title: 'ClinicBook | رعاية أقرب. حياة أفضل.',
    description: 'اكتشف طبيبك واحجز موعدك مباشرة، وأدر مواعيد عيادتك وفريقك في مساحة واحدة.',
  },
  twitter: {
    card: 'summary',
    title: 'ClinicBook | رعاية أقرب. حياة أفضل.',
    description: 'حجز المواعيد الطبية وإدارة العيادات والمراكز الصحية في سوريا.',
  },
};

// Per-request CSP nonces and personalized snapshots cannot use a shared static document.
export const dynamic = 'force-dynamic';

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const initialData = await fetchAppData().catch(() => null);
  return (
    <html lang="ar" dir="rtl">
      <head>
        <link
          rel="preload"
          href="/fonts/plex-400.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
      </head>
      <body>
        <DirectionProvider dir="rtl">
          <AppProvider initialData={initialData}>{children}</AppProvider>
        </DirectionProvider>
      </body>
    </html>
  );
}

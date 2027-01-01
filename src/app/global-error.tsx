'use client';

import Link from 'next/link';

export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="ar" dir="rtl">
      <body
        style={{
          margin: 0,
          minHeight: '100vh',
          display: 'grid',
          placeItems: 'center',
          padding: '24px',
          background: '#f6f7f5',
          color: '#1b2722',
          fontFamily: "'IBM Plex Sans Arabic', system-ui, sans-serif",
        }}
      >
        <main
          style={{
            maxWidth: '480px',
            background: '#ffffff',
            border: '1px solid #d7e0da',
            borderRadius: '14px',
            padding: '28px',
            textAlign: 'start',
          }}
        >
          <h1 style={{ fontSize: '22px', margin: '0 0 10px' }}>حدث خطأ غير متوقع</h1>
          <p style={{ fontSize: '14px', lineHeight: 1.7, color: '#4d5e56', margin: '0 0 20px' }}>
            تعذر عرض الصفحة حالياً. يمكنك إعادة المحاولة أو العودة إلى الصفحة الرئيسية.
          </p>
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={reset}
              style={{
                minHeight: '44px',
                padding: '0 18px',
                borderRadius: '10px',
                border: '1px solid #226650',
                background: '#226650',
                color: '#ffffff',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              إعادة المحاولة
            </button>
            <Link
              href="/"
              style={{
                minHeight: '44px',
                padding: '0 18px',
                borderRadius: '10px',
                border: '1px solid #cdd8d1',
                background: '#ffffff',
                color: '#1b2722',
                textDecoration: 'none',
                display: 'inline-flex',
                alignItems: 'center',
                fontWeight: 600,
              }}
            >
              العودة للرئيسية
            </Link>
          </div>
        </main>
      </body>
    </html>
  );
}

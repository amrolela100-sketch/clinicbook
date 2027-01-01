/**
 * Formula-injection-safe CSV builder and filename sanitizer.
 */

const FORMULA_PREFIX = /^[\t\r ]*[=+\-@\t\r]/;

export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const raw = String(value);
  const neutralized = FORMULA_PREFIX.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(neutralized) || neutralized.startsWith("'")) {
    return `"${neutralized.replaceAll('"', '""')}"`;
  }
  return neutralized;
}

export function buildSafeCsv(
  headers: readonly string[],
  rows: readonly (readonly unknown[])[],
): string {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((row) => row.map(escapeCsvCell).join(',')),
  ];
  return `\uFEFF${lines.join('\r\n')}`;
}

export function sanitizeCsvFilename(name: string, fallback = 'export.csv'): string {
  const base = name
    .replace(/[\\/\0\r\n]+/g, '-')
    .replace(/\.{2,}/g, '-')
    .replace(/[^a-zA-Z0-9._-\u0600-\u06FF]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '');
  if (!base) return fallback;
  return base.toLowerCase().endsWith('.csv') ? base : `${base}.csv`;
}

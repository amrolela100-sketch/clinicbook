/**
 * Maps legacy doctor portrait filenames (.jpg) and clean filenames (.webp)
 * to safe same-origin paths under /images/.
 */

const LEGACY_DOCTOR_IMAGE_MAP: Readonly<Record<string, string>> = {
  'doctor-3.jpg': '/images/doctor-3.webp',
  'doctor-4.jpg': '/images/doctor-4.webp',
  'doctor-5.jpg': '/images/doctor-5.webp',
  'doctor-6.jpg': '/images/doctor-6.webp',
  'doctor-hala.jpg': '/images/doctor-hala.webp',
  'doctor-samir.jpg': '/images/doctor-samir.webp',
};

const SAFE_IMAGE_FILENAME = /^[a-z0-9][a-z0-9_-]*\.(?:webp|jpg|jpeg|png|avif)$/i;

export function resolveDoctorImagePath(image?: string | null): string | null {
  if (!image) return null;
  const trimmed = image.trim();
  if (!trimmed || trimmed.includes('..') || trimmed.includes('\\')) return null;

  const withoutPrefix = trimmed.startsWith('/images/') ? trimmed.slice('/images/'.length) : trimmed;

  if (withoutPrefix.includes('/')) return null;

  const lower = withoutPrefix.toLowerCase();
  const mapped = LEGACY_DOCTOR_IMAGE_MAP[lower];
  if (mapped) return mapped;

  if (!SAFE_IMAGE_FILENAME.test(withoutPrefix)) return null;
  return `/images/${withoutPrefix}`;
}

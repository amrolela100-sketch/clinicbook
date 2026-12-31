import { metadataForClinicRoute, renderClinicRoute } from '@/lib/clinic-routes';

export const generateMetadata = () => metadataForClinicRoute('/reset-password');
export default function ResetPasswordPage() {
  return renderClinicRoute('/reset-password');
}

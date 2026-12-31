import { metadataForClinicRoute, renderClinicRoute } from '@/lib/clinic-routes';

export const generateMetadata = () => metadataForClinicRoute('/account');
export default function AccountRoute() {
  return renderClinicRoute('/account');
}

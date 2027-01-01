import 'server-only';
import type { ActionResult, User } from '../types';
import {
  handleBillingRequest,
  handleBranch,
  handleDoctorFee,
  handleNotification,
  handleSettings,
  handleTeam,
} from './actions/organization-actions';
import {
  handleMedical,
  handlePayment,
  handleReview,
  handleTransition,
} from './actions/appointment-actions';
import { handleException, handleSchedule } from './actions/schedule-actions';
import { handleOnboard } from './actions/onboard-action';
import { handleReference, handleSubscription, handleVerify } from './actions/admin-actions';
import { SupabaseActionError, type ActionHandler } from './actions/types';

export { SupabaseActionError };

const ACTION_HANDLERS: Readonly<Record<string, ActionHandler>> = {
  transition: handleTransition,
  onboard: handleOnboard,
  payment: handlePayment,
  medical: handleMedical,
  schedule: handleSchedule,
  exception: handleException,
  team: handleTeam,
  branch: handleBranch,
  doctorFee: handleDoctorFee,
  settings: handleSettings,
  review: handleReview,
  notification: handleNotification,
  billingRequest: handleBillingRequest,
  verify: handleVerify,
  subscription: handleSubscription,
  reference: handleReference,
};

export async function executeSupabaseAction(
  user: User,
  action: string,
  payload: unknown,
): Promise<ActionResult<unknown>> {
  const handler = Object.prototype.hasOwnProperty.call(ACTION_HANDLERS, action)
    ? ACTION_HANDLERS[action]
    : undefined;

  if (!handler) {
    throw new SupabaseActionError('إجراء غير معروف.', 400, 'UNKNOWN_ACTION');
  }

  const { createSupabaseServer } = await import('../supabase/server');
  const serverClient = await createSupabaseServer();
  return handler({ user, serverClient, payload });
}

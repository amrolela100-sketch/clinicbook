import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ActionResult, User } from '../../types';
import { translatePostgresError, type PostgresErrorLike } from '../../domain/postgres-errors';

export class SupabaseActionError extends Error {
  constructor(
    message: string,
    public status = 422,
    public code = 'ACTION_ERROR',
  ) {
    super(message);
  }
}

export interface ActionContext {
  user: User;
  serverClient: SupabaseClient;
  payload: unknown;
}

export type ActionHandler = (ctx: ActionContext) => Promise<ActionResult<unknown>>;

export function slugify(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '-')
    .replace(/[^\p{L}\p{N}-]+/gu, '')
    .slice(0, 50);
}

export function throwTranslatedError(
  err: PostgresErrorLike | null | undefined,
  fallbackMessage: string,
): never {
  const translated = translatePostgresError(err, fallbackMessage);
  throw new SupabaseActionError(translated.error, translated.status, translated.code);
}

export async function discardPendingInvitation(
  client: SupabaseClient,
  args: {
    p_user_id: string;
    p_email: string;
    p_actor_id: string;
    p_purpose: 'clinic_onboarding' | 'team_member';
    p_org: string | null;
  },
): Promise<void> {
  if (typeof client.rpc !== 'function') return;
  try {
    const { error } = await client.rpc('discard_pending_invitation', args);
    if (error) console.error('[Pending Invitation Cleanup Error]:', error.message);
  } catch (error) {
    // Preserve the original action error; never fall back to deleting an
    // arbitrary Auth account when safe rollback cannot be verified.
    console.error('[Pending Invitation Cleanup Error]:', error);
  }
}

import { NextResponse } from 'next/server';
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { demoEnabled } from '@/lib/auth/session';
import { limitHttpRequest } from '@/lib/http-rate-limit';
import { RATE_LIMIT_CONFIGS } from '@/lib/rate-limit';
import type { User } from '@/lib/types';

const jobCounts = z.object({
  expiredCount: z.number().int().nonnegative(),
  noShowCount: z.number().int().nonnegative(),
  reminderCount: z.number().int().nonnegative(),
  subscriptionExpiredCount: z.number().int().nonnegative(),
  archivedCount: z.number().int().nonnegative(),
});

function cronResponse(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

function constantTimeSecretMatch(providedHeader: string, expectedSecret: string): boolean {
  const providedDigest = createHash('sha256').update(providedHeader).digest();
  const expectedDigest = createHash('sha256').update(`Bearer ${expectedSecret}`).digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

/**
 * Cloud retention cron endpoint invoked periodically to expire stale holds
 * and process retention jobs.
 */
export async function POST(req: Request) {
  try {
    const authHeader = req.headers.get('authorization') ?? '';
    const cronSecret = process.env.CRON_SECRET?.trim() ?? '';

    if (!cronSecret || (process.env.NODE_ENV === 'production' && cronSecret.length < 32)) {
      return cronResponse(
        {
          success: false,
          code: 'CRON_NOT_CONFIGURED',
          error: 'خدمة الجدولة غير مهيأة أمنياً على الخادم.',
        },
        500,
      );
    }

    if (!constantTimeSecretMatch(authHeader, cronSecret)) {
      const rateResponse = await limitHttpRequest(
        req,
        '/api/cron/retention:auth_fail',
        RATE_LIMIT_CONFIGS.login,
      );
      if (rateResponse) return rateResponse;

      return cronResponse(
        {
          success: false,
          code: 'UNAUTHORIZED',
          error: 'غير مصرح باستدعاء مهمة الجدولة التلقائية.',
        },
        401,
      );
    }

    if (!demoEnabled()) {
      const { createSupabaseAdmin } = await import('@/lib/supabase/admin');
      const adminClient = createSupabaseAdmin();
      const controller = new AbortController();
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeout = setTimeout(() => {
          controller.abort();
          reject(new Error('RETENTION_TIMEOUT'));
        }, 10_000);
      });
      let rpcResult;
      try {
        rpcResult = await Promise.race([
          adminClient.rpc('run_retention_jobs').abortSignal(controller.signal),
          timeoutPromise,
        ]);
      } finally {
        if (timeout !== undefined) clearTimeout(timeout);
      }
      const { data: result, error: rpcErr } = rpcResult;
      if (rpcErr) {
        throw new Error('Retention jobs failed');
      }

      return cronResponse({
        success: true,
        timestamp: new Date().toISOString(),
        data: jobCounts.parse(result),
      });
    }

    const { checkUpcomingAppointmentsRetention } =
      await import('@/lib/agent/schedules/appointment_retention');
    const { audit, appointments, expirePending } = await import('@/lib/demo-db');

    const expiredCount = appointments().filter(
      (appointment) =>
        appointment.status === 'pending' &&
        appointment.expiresAt &&
        new Date(appointment.expiresAt) <= new Date(),
    ).length;
    expirePending();

    const retentionResult = await checkUpcomingAppointmentsRetention(24);

    const systemBot: User = {
      id: 'eve-retention-cron',
      name: 'مجدول ClinicBook الآلي',
      email: 'cron@clinicbook.local',
      role: 'super_admin',
    };

    if (retentionResult.candidatesForConfirmation.length > 0) {
      for (const candidate of retentionResult.candidatesForConfirmation) {
        audit(systemBot, 'appointment.retention_scanned', candidate.appointmentId);
      }
    }

    return cronResponse({
      success: true,
      timestamp: new Date().toISOString(),
      data: {
        checkedCount: retentionResult.checkedCount,
        upcomingCount: retentionResult.upcomingCount,
        expiredCount,
      },
    });
  } catch (error) {
    console.error('[Retention Cron Error]:', error instanceof Error ? error.name : 'UnknownError');
    return cronResponse(
      {
        success: false,
        code: 'INTERNAL_ERROR',
        error: 'حدث خطأ أثناء تنفيذ مهمة الجدولة الدائمة.',
      },
      500,
    );
  }
}

export async function GET(req: Request) {
  return POST(req);
}

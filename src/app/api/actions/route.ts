import { NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { currentUser, demoEnabled } from '@/lib/auth/session';
import { limitHttpRequest } from '@/lib/http-rate-limit';
import { RATE_LIMIT_CONFIGS } from '@/lib/rate-limit';

function revalidateAppPaths() {
  try {
    revalidatePath('/workspace');
    revalidatePath('/my-appointments');
  } catch {
    // Safe fallback if called outside Next.js request context (e.g. tests)
  }
}

export async function POST(request: Request) {
  try {
    const rateResponse = await limitHttpRequest(
      request,
      '/api/actions',
      RATE_LIMIT_CONFIGS.actions,
    );
    if (rateResponse) return rateResponse;

    const raw = await request.json().catch(() => null);
    const envelope = z.object({ action: z.string(), payload: z.unknown() }).parse(raw);

    if (!demoEnabled()) {
      const user = await currentUser();
      if (!user) {
        return NextResponse.json(
          { success: false, error: 'يرجى تسجيل الدخول.', code: 'UNAUTHORIZED' },
          { status: 401 },
        );
      }
      const actorRate = await limitHttpRequest(
        request,
        '/api/actions:actor',
        RATE_LIMIT_CONFIGS.actionActor,
        user.id,
      );
      if (actorRate) return actorRate;

      const { executeSupabaseAction, SupabaseActionError } =
        await import('@/lib/services/supabase-actions-service');
      try {
        const result = await executeSupabaseAction(user, envelope.action, envelope.payload);
        if (result.success) revalidateAppPaths();
        return NextResponse.json(result);
      } catch (err) {
        if (err instanceof SupabaseActionError) {
          return NextResponse.json(
            { success: false, error: err.message, code: err.code },
            { status: err.status },
          );
        }
        throw err;
      }
    }

    const user = await currentUser();
    if (user) {
      const actorRate = await limitHttpRequest(
        request,
        '/api/actions:actor',
        RATE_LIMIT_CONFIGS.actionActor,
        user.id,
      );
      if (actorRate) return actorRate;
    }

    const { executeDemoAction, DemoActionError } =
      await import('@/lib/services/demo-actions-service');
    try {
      const result = await executeDemoAction(user, envelope.action, envelope.payload);
      revalidateAppPaths();
      return NextResponse.json(result);
    } catch (err) {
      if (err instanceof DemoActionError) {
        return NextResponse.json({ success: false, error: err.message }, { status: err.status });
      }
      throw err;
    }
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json(
        { success: false, error: 'تحقق من الحقول المطلوبة وصحة القيم.', code: 'VALIDATION_ERROR' },
        { status: 422 },
      );
    }
    console.error('Action failed:', e instanceof Error ? e.name : 'UnknownError');
    return NextResponse.json(
      { success: false, error: 'تعذر تنفيذ الإجراء، حاول مجدداً.' },
      { status: 500 },
    );
  }
}

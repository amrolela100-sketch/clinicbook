import { demoEnabled } from '@/lib/auth/session';
import { NextResponse } from 'next/server';
import { getSupabaseSlots } from '@/lib/services/supabase-booking-service';
import { RATE_LIMIT_CONFIGS } from '@/lib/rate-limit';
import { limitHttpRequest } from '@/lib/http-rate-limit';
import { isValidCalendarDate } from '@/lib/domain/locale';
import { z } from 'zod';

export async function GET(request: Request) {
  const rateResponse = await limitHttpRequest(request, '/api/slots', RATE_LIMIT_CONFIGS.slots);
  if (rateResponse) return rateResponse;

  const url = new URL(request.url);
  const q = Object.fromEntries(url.searchParams);
  const p = z
    .object({
      doctorId: z.string().min(1),
      date: z.string().refine(isValidCalendarDate),
      clinicId: z.string().optional(),
    })
    .safeParse(q);

  if (!p.success)
    return NextResponse.json(
      { success: false, error: 'تاريخ أو معرف طبيب غير صالح' },
      { status: 400 },
    );

  if (!demoEnabled()) {
    const result = await getSupabaseSlots(p.data.doctorId, p.data.date, p.data.clinicId);
    const status = result.success ? 200 : result.code === 'INTERNAL_ERROR' ? 500 : 422;
    return NextResponse.json(result, {
      status,
      headers: { 'Cache-Control': 'no-store' },
    });
  }

  const { slotsFor } = await import('@/lib/services/booking-service');
  return NextResponse.json(
    { success: true, data: slotsFor(p.data.doctorId, p.data.date, new Date(), p.data.clinicId) },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

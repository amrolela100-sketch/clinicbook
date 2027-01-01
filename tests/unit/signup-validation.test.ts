import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const mockGetUser = vi.hoisted(() => vi.fn());

vi.mock('@supabase/ssr', () => ({
  createServerClient: vi.fn(() => ({
    auth: { getUser: mockGetUser },
  })),
}));

import { medicalSchema, teamSchema, doctorFeeSchema } from '@/lib/action-schemas';
import { middleware } from '@/middleware';

describe('Action Schemas & Middleware Hardening', () => {
  beforeEach(() => {
    mockGetUser.mockReset();
  });

  it('enforces finite fee bounds, normalized emails, and strict followUp calendar dates', () => {
    expect(
      teamSchema.parse({
        name: 'د. مازن',
        email: '  Doctor@Clinic.SY ',
        role: 'doctor',
        specialty: 'الطب العام',
        fee: 30,
      }).email,
    ).toBe('doctor@clinic.sy');

    expect(
      doctorFeeSchema.safeParse({ id: 'doc-1', fee: Number.POSITIVE_INFINITY, followUpFee: 10 })
        .success,
    ).toBe(false);
    expect(
      doctorFeeSchema.safeParse({ id: 'doc-1', fee: 1_000_001, followUpFee: 10 }).success,
    ).toBe(false);

    expect(
      medicalSchema.safeParse({
        appointmentId: 'appt-1',
        diagnosis: 'تشخيص تجريبي',
        followUp: '2027-02-31',
      }).success,
    ).toBe(false);

    expect(
      medicalSchema.safeParse({
        appointmentId: 'appt-1',
        diagnosis: 'تشخيص تجريبي',
        followUp: '2027-02-28',
      }).success,
    ).toBe(true);
  });

  it('rejects non-exact application/json MIME types with no-store headers on API POST', async () => {
    const req = new NextRequest('http://localhost:3000/api/actions', {
      method: 'POST',
      headers: {
        host: 'localhost:3000',
        origin: 'http://localhost:3000',
        'content-type': 'application/json-patch+json',
        'content-length': '2',
      },
      body: '{}',
    });
    const res = await middleware(req);
    expect(res.status).toBe(415);
    expect(res.headers.get('Cache-Control')).toContain('no-store');
  });

  it('skips Supabase getUser() on /api/health and /api/cron/retention', async () => {
    process.env.CLINICBOOK_MODE = 'production';
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://clinicbook.supabase.co';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key';

    await middleware(
      new NextRequest('http://localhost:3000/api/health', { headers: { host: 'localhost:3000' } }),
    );
    await middleware(
      new NextRequest('http://localhost:3000/api/cron/retention', {
        headers: { host: 'localhost:3000' },
      }),
    );
    expect(mockGetUser).not.toHaveBeenCalled();
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('server-only', () => ({}));

const mockState = vi.hoisted(() => ({
  user: null as {
    id: string;
    name: string;
    email: string;
    role: string;
    organizationId?: string;
    clinicId?: string;
  } | null,
  configured: true,
  tables: {} as Record<
    string,
    { data: unknown; error: { code?: string; message?: string } | null }
  >,
  rpcs: {} as Record<string, { data: unknown; error: { code?: string; message?: string } | null }>,
  queriedTables: [] as string[],
  limitsSeen: [] as number[],
}));

vi.mock('@/lib/auth/session', () => ({
  currentUser: vi.fn(async () => mockState.user),
  isSupabaseConfigured: vi.fn(() => mockState.configured),
  demoEnabled: vi.fn(() => false),
}));

vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServer: vi.fn(async () => ({
    from: (table: string) => {
      mockState.queriedTables.push(table);
      const entry = mockState.tables[table] ?? { data: [], error: null };
      const builder: Record<string, unknown> = {};
      Object.assign(builder, {
        select: vi.fn(() => builder),
        eq: vi.fn(() => builder),
        order: vi.fn(() => builder),
        limit: vi.fn((n: number) => {
          mockState.limitsSeen.push(n);
          return builder;
        }),
        maybeSingle: vi.fn(async () => entry),
        then: (onfulfilled?: (v: typeof entry) => unknown, onrejected?: (r: unknown) => unknown) =>
          Promise.resolve(entry).then(onfulfilled, onrejected),
      });
      return builder;
    },
    rpc: vi.fn(async (fn: string) => mockState.rpcs[fn] ?? { data: [], error: null }),
  })),
}));

import { fetchSupabaseAppData } from '@/lib/services/supabase-data-service';
import { mapDoctorRow, mapOrganizationRow } from '@/lib/services/supabase-mappers';

describe('Supabase Data Service & Mappers', () => {
  beforeEach(() => {
    mockState.user = null;
    mockState.configured = true;
    mockState.tables = {};
    mockState.rpcs = {};
    mockState.queriedTables = [];
    mockState.limitsSeen = [];
  });

  it('maps undefined booking_horizon_days to undefined so org tier fallback applies', () => {
    const doc = mapDoctorRow({
      id: 'd1',
      full_name: 'طبيب',
      title_ar: 'طبيب عام',
      specialty_id: 'sp-1',
      specialty_name: 'الطب العام',
      organization_id: 'org-1',
      clinic_id: 'c1',
      clinic_name: 'العيادة',
      city_name: 'دمشق',
      district: 'المزة',
      consultation_fee: 20,
      follow_up_fee: 10,
      rating_avg: 4.5,
      reviews_count: 5,
      years_of_experience: 6,
      bio_ar: 'وصف',
      avatar_url: 'doctor-3.jpg',
      license_number: 'LIC-1',
      verification_status: 'approved',
      is_listed_publicly: true,
    });
    expect(doc.bookingHorizonDays).toBeUndefined();
    expect(doc.image).toBe('/images/doctor-3.webp');

    const org = mapOrganizationRow({
      id: 'org-1',
      name: 'المركز',
      subscriptions: [{ tier: 'enterprise', status: 'active' }],
    });
    expect(org.tier).toBe('enterprise');
    expect(org.subscriptionStatus).toBe('active');
  });

  it('queries medical_records for solo clinic_owner who is also a clinic doctor and applies row limits', async () => {
    mockState.user = {
      id: 'solo-1',
      name: 'د. سامر',
      email: 'solo@clinic.test',
      role: 'clinic_owner',
      organizationId: 'org-solo',
    };
    mockState.tables['organizations'] = {
      data: {
        id: 'org-solo',
        name: 'عيادة سامر',
        verification_status: 'approved',
        subscriptions: [{ tier: 'clinic_pro', status: 'active' }],
      },
      error: null,
    };
    mockState.rpcs['tenant_doctors_directory'] = {
      data: [
        {
          id: 'solo-1',
          full_name: 'سامر',
          specialty_name: 'الطب العام',
          organization_id: 'org-solo',
          clinic_id: 'c-1',
          clinic_name: 'الفرع الرئيسي',
          city_name: 'دمشق',
          district: 'المزة',
          consultation_fee: 25,
          follow_up_fee: 15,
          verification_status: 'approved',
          is_listed_publicly: true,
        },
      ],
      error: null,
    };
    mockState.tables['medical_records'] = {
      data: [
        {
          appointment_id: 'appt-1',
          diagnosis: 'التهاب بسيط',
          chief_complaint: 'ألم حلق',
          doctor_notes: 'راحة',
          prescription_items: [],
          is_visible_to_patient: true,
        },
      ],
      error: null,
    };

    const data = await fetchSupabaseAppData();
    expect(mockState.queriedTables).toContain('medical_records');
    expect(data.records).toHaveLength(1);
    expect(data.doctors[0].bookingHorizonDays).toBe(90);
    expect(mockState.limitsSeen.length).toBeGreaterThan(0);
    expect(Math.max(...mockState.limitsSeen)).toBeLessThanOrEqual(500);
  });

  it('propagates 42501 tenant appointment authorization errors instead of falling back silently', async () => {
    mockState.user = {
      id: 'owner-2',
      name: 'مالك',
      email: 'o2@clinic.test',
      role: 'clinic_owner',
      organizationId: 'org-2',
    };
    mockState.tables['organizations'] = {
      data: { id: 'org-2', name: 'مركز 2', verification_status: 'approved' },
      error: null,
    };
    mockState.rpcs['get_tenant_appointments'] = {
      data: null,
      error: { code: '42501', message: 'FORBIDDEN' },
    };

    await expect(fetchSupabaseAppData()).rejects.toThrow('TENANT_APPOINTMENTS_FORBIDDEN');
  });
});

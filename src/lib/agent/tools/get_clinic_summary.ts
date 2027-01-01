import { z } from 'zod';
import { formatInTimeZone } from 'date-fns-tz';
import { defineTool } from '../types';
import { currentUser, demoEnabled, isSupabaseConfigured } from '@/lib/auth/session';
import { CLINIC_TIMEZONE, isValidCalendarDate } from '@/lib/domain/locale';
import type { Doctor } from '@/lib/types';
import type {
  TenantAppointmentRpcRow,
  TenantDoctorDirectoryRow,
} from '@/lib/supabase/database.types';

export interface ClinicDailySummary {
  date: string;
  totalAppointments: number;
  confirmedCount: number;
  checkedInCount: number;
  completedCount: number;
  pendingCount: number;
  cancelledCount: number;
  totalEstimatedRevenue: number;
  doctorLoad: Array<{
    doctorId: string;
    doctorName: string;
    specialty: string;
    appointmentCount: number;
  }>;
}

function emptySummary(date: string): ClinicDailySummary {
  return {
    date,
    totalAppointments: 0,
    confirmedCount: 0,
    checkedInCount: 0,
    completedCount: 0,
    pendingCount: 0,
    cancelledCount: 0,
    totalEstimatedRevenue: 0,
    doctorLoad: [],
  };
}

/**
 * Operational daily summary tool strictly scoped to the verified staff actor's
 * organization, branch (receptionist), or personal queue (doctor).
 */
export default defineTool({
  name: 'get_clinic_summary',
  description: 'جلب ملخص مواعيد وإيرادات العيادة والضغط التشغيلي ليوم محدد',
  inputSchema: z.object({
    date: z
      .string()
      .refine(isValidCalendarDate)
      .optional()
      .describe('تاريخ اليوم المطلوب YYYY-MM-DD'),
  }),
  async execute({ date }, context) {
    const targetDate = date ?? formatInTimeZone(new Date(), CLINIC_TIMEZONE, 'yyyy-MM-dd');
    const actor = context?.actor ?? (await currentUser().catch(() => null));

    if (
      !actor ||
      !actor.organizationId ||
      !['clinic_owner', 'doctor', 'receptionist'].includes(actor.role)
    ) {
      return { success: false, summary: emptySummary(targetDate) };
    }

    const orgId = actor.organizationId;

    if (!demoEnabled()) {
      if (!isSupabaseConfigured()) {
        return { success: false, summary: emptySummary(targetDate) };
      }

      const { createSupabaseServer } = await import('@/lib/supabase/server');
      const client = await createSupabaseServer();
      const [{ data: rawAppts, error: apptsErr }, { data: rawDocs }] = await Promise.all([
        client.rpc('get_tenant_appointments', { p_org: orgId }),
        client.rpc('tenant_doctors_directory', { p_org: orgId }),
      ]);

      if (apptsErr) {
        return { success: false, summary: emptySummary(targetDate) };
      }

      const appts = (Array.isArray(rawAppts) ? rawAppts : []) as TenantAppointmentRpcRow[];
      const docs = (Array.isArray(rawDocs) ? rawDocs : []) as TenantDoctorDirectoryRow[];

      const dayAppts = appts.filter((a) => {
        if (formatInTimeZone(new Date(a.start_at), CLINIC_TIMEZONE, 'yyyy-MM-dd') !== targetDate) {
          return false;
        }
        if (actor.role === 'doctor') return a.doctor_id === actor.id;
        if (actor.role === 'receptionist' && actor.clinicId) return a.clinic_id === actor.clinicId;
        return true;
      });

      const doctorLoadMap = new Map<string, number>();
      for (const a of dayAppts) {
        doctorLoadMap.set(a.doctor_id, (doctorLoadMap.get(a.doctor_id) ?? 0) + 1);
      }

      const scopedDocs = docs.filter((d) => {
        if (actor.role === 'doctor') return d.id === actor.id;
        if (actor.role === 'receptionist' && actor.clinicId) return d.clinic_id === actor.clinicId;
        return true;
      });

      return {
        success: true,
        summary: {
          date: targetDate,
          totalAppointments: dayAppts.length,
          confirmedCount: dayAppts.filter((a) => a.status === 'confirmed').length,
          checkedInCount: dayAppts.filter((a) => a.status === 'checked_in').length,
          completedCount: dayAppts.filter((a) => a.status === 'completed').length,
          pendingCount: dayAppts.filter((a) => a.status === 'pending').length,
          cancelledCount: dayAppts.filter((a) => a.status === 'cancelled').length,
          totalEstimatedRevenue: dayAppts
            .filter((a) => ['confirmed', 'checked_in', 'completed'].includes(a.status))
            .reduce((sum, a) => sum + Number(a.fee_amount ?? 0), 0),
          doctorLoad: scopedDocs.map((d) => ({
            doctorId: d.id,
            doctorName: d.full_name,
            specialty: d.specialty_name ?? 'الطب العام',
            appointmentCount: doctorLoadMap.get(d.id) ?? 0,
          })),
        } satisfies ClinicDailySummary,
      };
    }

    const { appointments, all } = await import('@/lib/demo-db');
    const allAppts = appointments();
    const allDoctors = all<Doctor>('doctor');

    const dayAppts = allAppts.filter((a) => {
      if (a.organizationId !== orgId) return false;
      if (formatInTimeZone(new Date(a.start), CLINIC_TIMEZONE, 'yyyy-MM-dd') !== targetDate) {
        return false;
      }
      if (actor.role === 'doctor') return a.doctorId === actor.id;
      if (actor.role === 'receptionist' && actor.clinicId) return a.clinicId === actor.clinicId;
      return true;
    });

    const doctorLoadMap = new Map<string, number>();
    for (const a of dayAppts) {
      doctorLoadMap.set(a.doctorId, (doctorLoadMap.get(a.doctorId) ?? 0) + 1);
    }

    const scopedDocs = allDoctors.filter((d) => {
      if (d.organizationId !== orgId) return false;
      if (actor.role === 'doctor') return d.id === actor.id;
      if (actor.role === 'receptionist' && actor.clinicId) return d.clinicId === actor.clinicId;
      return true;
    });

    return {
      success: true,
      summary: {
        date: targetDate,
        totalAppointments: dayAppts.length,
        confirmedCount: dayAppts.filter((a) => a.status === 'confirmed').length,
        checkedInCount: dayAppts.filter((a) => a.status === 'checked_in').length,
        completedCount: dayAppts.filter((a) => a.status === 'completed').length,
        pendingCount: dayAppts.filter((a) => a.status === 'pending').length,
        cancelledCount: dayAppts.filter((a) => a.status === 'cancelled').length,
        totalEstimatedRevenue: dayAppts
          .filter((a) => ['confirmed', 'checked_in', 'completed'].includes(a.status))
          .reduce((sum, a) => sum + (a.fee || 0), 0),
        doctorLoad: scopedDocs.map((d) => ({
          doctorId: d.id,
          doctorName: d.name,
          specialty: d.specialty,
          appointmentCount: doctorLoadMap.get(d.id) ?? 0,
        })),
      } satisfies ClinicDailySummary,
    };
  },
});

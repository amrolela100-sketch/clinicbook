import { describe, it, expect } from 'vitest';
import bookAppointmentTool from '../../src/lib/agent/tools/book_appointment';
import handlePatientResponseTool from '../../src/lib/agent/tools/handle_patient_response';
import getClinicSummaryTool from '../../src/lib/agent/tools/get_clinic_summary';
import { checkUpcomingAppointmentsRetention } from '../../src/lib/agent/schedules/appointment_retention';
import { all, appointments, saveAppointment, db } from '../../src/lib/demo-db';
import type { Doctor, User } from '../../src/lib/types';

describe('ClinicBook AI Agent Tools & Schedules', () => {
  it('book_appointment rejects invalid ISO datetime parameters via Zod', async () => {
    const firstDoctor = all<Doctor>('doctor')[0];

    await expect(
      bookAppointmentTool.inputSchema.parseAsync({
        doctorId: firstDoctor.id,
        start: 'invalid-date',
        patientName: 'أحمد علي',
        phone: '0501234567',
      }),
    ).rejects.toThrow();
  });

  it('book_appointment requires an authenticated patient actor', async () => {
    const firstDoctor = all<Doctor>('doctor')[0];
    const res = await bookAppointmentTool.execute({
      doctorId: firstDoctor.id,
      start: '2030-01-02T09:00:00.000Z',
      patientName: 'مريض اختبار',
      phone: '+963991112233',
      visitType: 'first_visit',
    });
    expect(res.success).toBe(false);
    expect(res.code).toBe('UNAUTHORIZED');
  });

  it('handle_patient_response denies unauthenticated actors and returns NOT_FOUND for authorized staff on missing appointment', async () => {
    const unauth = await handlePatientResponseTool.execute({
      appointmentId: 'non-existent-uuid',
      action: 'confirm_attendance',
      reason: '',
    });
    expect(unauth.success).toBe(false);
    expect(unauth.code).toBe('FORBIDDEN');

    const ownerActor: User = {
      id: 'owner-1',
      name: 'مالك المركز',
      email: 'owner@clinic1.demo',
      role: 'clinic_owner',
      organizationId: 'org-1',
    };
    const result = await handlePatientResponseTool.execute(
      {
        appointmentId: 'non-existent-uuid',
        action: 'confirm_attendance',
        reason: '',
      },
      { actor: ownerActor },
    );
    expect(result.success).toBe(false);
    expect(result.code).toBe('NOT_FOUND');
  });

  it('checkUpcomingAppointmentsRetention computes upcoming candidates correctly', async () => {
    const result = await checkUpcomingAppointmentsRetention(48, new Date('2026-10-18T00:00:00Z'));
    expect(result).toHaveProperty('checkedCount');
    expect(result).toHaveProperty('upcomingCount');
    expect(Array.isArray(result.candidatesForConfirmation)).toBe(true);
  });

  it('get_clinic_summary denies unauthenticated calls and computes metrics for authorized staff', async () => {
    const denied = await getClinicSummaryTool.execute({ date: '2026-10-18' });
    expect(denied.success).toBe(false);
    expect(denied.summary.totalAppointments).toBe(0);

    const template = appointments()[0];
    const ownerActor: User = {
      id: 'owner-1',
      name: 'مالك المركز',
      email: 'owner@clinic1.demo',
      role: 'clinic_owner',
      organizationId: template.organizationId,
    };
    const result = await getClinicSummaryTool.execute(
      { date: '2026-10-18' },
      { actor: ownerActor },
    );
    expect(result.success).toBe(true);
    expect(result.summary).toHaveProperty('totalAppointments');
    expect(result.summary).toHaveProperty('totalEstimatedRevenue');
    expect(Array.isArray(result.summary.doctorLoad)).toBe(true);
  });

  it('assigns a late UTC appointment to the following Damascus day in demo summaries', async () => {
    const template = appointments()[0];
    const id = 'timezone-summary-midnight-fixture';
    const ownerActor: User = {
      id: 'owner-1',
      name: 'مالك المركز',
      email: 'owner@clinic1.demo',
      role: 'clinic_owner',
      organizationId: template.organizationId,
    };
    saveAppointment({
      ...template,
      id,
      start: '2030-01-01T23:30:00.000Z',
      end: '2030-01-02T00:00:00.000Z',
      status: 'confirmed',
      fee: 42,
    });
    try {
      const nextDay = await getClinicSummaryTool.execute(
        { date: '2030-01-02' },
        { actor: ownerActor },
      );
      expect(nextDay.summary.totalAppointments).toBe(1);
      expect(nextDay.summary.totalEstimatedRevenue).toBe(42);
      const utcDay = await getClinicSummaryTool.execute(
        { date: '2030-01-01' },
        { actor: ownerActor },
      );
      expect(utcDay.summary.totalAppointments).toBe(0);
    } finally {
      db.prepare('DELETE FROM appointments WHERE id=?').run(id);
    }
  });
});

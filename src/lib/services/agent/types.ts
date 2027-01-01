import { z } from 'zod';
import { isValidCalendarDate } from '../../domain/locale';
import type { ClinicDailySummary } from '../../agent/tools/get_clinic_summary';

export interface AgentDoctorCard {
  doctorId: string;
  doctorName: string;
  specialty: string;
  clinic: string;
  fee: number;
  availableSlotsCount: number;
  slots: { start: string; end: string }[];
  date: string;
  isFutureDate?: boolean;
}

export interface AgentMessageResult {
  reply: string;
  intent: 'emergency' | 'slots_found' | 'booked' | 'cancelled' | 'clinic_summary' | 'general';
  emergency?: boolean;
  doctors?: AgentDoctorCard[];
  bookingDetails?: Record<string, unknown>;
  clinicSummary?: ClinicDailySummary;
  suggestedActions?: string[];
}

export const messageInputSchema = z.object({
  message: z
    .string()
    .trim()
    .min(1, 'الرسالة لا يمكن أن تكون فارغة')
    .max(2000, 'يجب ألا تتجاوز الرسالة 2000 حرف'),
  sessionId: z.string().optional(),
  date: z.string().refine(isValidCalendarDate).optional(),
  now: z.union([z.date(), z.string().datetime()]).optional(),
});

export type ProcessMessageInput = z.infer<typeof messageInputSchema>;

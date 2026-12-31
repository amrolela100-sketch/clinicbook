import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { bookingInputSchema } from '@/lib/services/supabase-booking-service';

// The slot RPC returns timestamptz values, and PostgREST serialises them with a
// numeric offset ("2027-01-01T07:00:00+00:00"), not with a Z. Zod's datetime()
// rejects offsets unless it is told to accept them, which made every booking on
// the Supabase path fail validation while the SQLite demo kept working.
describe('booking input accepts the timestamps the slot RPC actually returns', () => {
  it('accepts a slot start with a numeric offset', () => {
    const parsed = bookingInputSchema.safeParse({
      doctorId: 'b9d1c118-7a8a-414b-a91d-5088e53b461f',
      start: '2027-01-01T07:00:00+00:00',
      visitType: 'first_visit',
      notes: '',
    });
    expect(parsed.success).toBe(true);
  });

  it('accepts a slot start with a Z suffix', () => {
    const parsed = bookingInputSchema.safeParse({
      doctor_id: 'b9d1c118-7a8a-414b-a91d-5088e53b461f',
      start_at: '2027-01-01T07:00:00Z',
    });
    expect(parsed.success).toBe(true);
  });

  it('still rejects a start that is not a timestamp', () => {
    const parsed = bookingInputSchema.safeParse({
      doctorId: 'b9d1c118-7a8a-414b-a91d-5088e53b461f',
      start: 'tomorrow morning',
    });
    expect(parsed.success).toBe(false);
  });
});

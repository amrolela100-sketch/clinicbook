import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('server-only', () => ({}));

const mockState = vi.hoisted(() => ({
  signUpResult: {
    data: { user: { id: 'existing-id', email: 'dup@test.com', identities: [] as unknown[] } },
    error: null as { message?: string; status?: number } | null,
  },
  resetResult: { error: null as { message?: string } | null },
  upsertCalls: 0,
  serverFromCalls: [] as string[],
}));

vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServer: vi.fn(async () => ({
    auth: {
      signUp: vi.fn(async () => mockState.signUpResult),
      resetPasswordForEmail: vi.fn(async () => mockState.resetResult),
      signOut: vi.fn(async () => ({ error: null })),
    },
    from: vi.fn((table: string) => {
      mockState.serverFromCalls.push(table);
      return {
        upsert: vi.fn(async () => {
          mockState.upsertCalls++;
          return { error: null };
        }),
      };
    }),
  })),
}));

vi.mock('@/lib/supabase/admin', () => ({
  createSupabaseAdmin: vi.fn(() => ({
    from: vi.fn(() => ({
      upsert: vi.fn(async () => {
        mockState.upsertCalls++;
        return { error: null };
      }),
    })),
  })),
}));

import { POST, DELETE } from '@/app/api/session/route';
import { _resetRateLimitStore } from '@/lib/rate-limit';

describe('Session Route Security Hardening', () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    _resetRateLimitStore();
    mockState.upsertCalls = 0;
    mockState.serverFromCalls = [];
    mockState.signUpResult = {
      data: { user: { id: 'existing-id', email: 'dup@test.com', identities: [] } },
      error: null,
    };
    process.env = {
      ...savedEnv,
      NODE_ENV: 'test',
      CLINICBOOK_MODE: 'production',
      TRUSTED_PROXY_HOPS: '1',
      NEXT_PUBLIC_SUPABASE_URL: 'https://clinicbook.supabase.co',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-key',
      SUPABASE_SERVICE_ROLE_KEY: 'service-key',
    };
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it('returns anti-enumeration confirmation for duplicate signup empty identities[] without overwriting profile or role', async () => {
    const req = new Request('http://localhost:3000/api/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.50' },
      body: JSON.stringify({
        mode: 'signup',
        fullName: 'مهاجم',
        email: 'dup@test.com',
        password: 'StrongPassword123!',
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { success?: boolean; needsConfirmation?: boolean };
    expect(body.needsConfirmation).toBe(true);
    expect(mockState.upsertCalls).toBe(0);
  });

  it('rejects passwords exceeding 128 characters', async () => {
    const req = new Request('http://localhost:3000/api/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.51' },
      body: JSON.stringify({
        email: 'user@test.com',
        password: 'A'.repeat(129),
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it('blocks recover mode in demo mode', async () => {
    process.env.CLINICBOOK_MODE = 'demo';
    const req = new Request('http://localhost:3000/api/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.52' },
      body: JSON.stringify({ mode: 'recover', password: 'NewPassword123!' }),
    });
    const res = await POST(req);
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  it('fails closed in reset mode when NEXT_PUBLIC_APP_URL is missing in production runtime', async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    delete process.env.NEXT_PUBLIC_APP_URL;
    delete process.env.UPSTASH_REDIS_REST_URL;

    const req = new Request('https://clinicbook.example/api/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.53' },
      body: JSON.stringify({ mode: 'reset', email: 'user@test.com' }),
    });
    const res = await POST(req);
    expect(res.status).toBeGreaterThanOrEqual(500);
  });

  it('isolates reset and signup rate-limit buckets and rate-limits DELETE logout', async () => {
    // Exhaust reset bucket is separate from signup bucket
    for (let i = 0; i < 10; i++) {
      await POST(
        new Request('http://localhost:3000/api/session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-for': `198.51.100.${i + 1}` },
          body: JSON.stringify({ mode: 'reset', email: 'bucket@test.com' }),
        }),
      );
    }
    const eleventhReset = await POST(
      new Request('http://localhost:3000/api/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.99' },
        body: JSON.stringify({ mode: 'reset', email: 'bucket@test.com' }),
      }),
    );
    expect(eleventhReset.status).toBe(429);

    const signupAfterReset = await POST(
      new Request('http://localhost:3000/api/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.100' },
        body: JSON.stringify({
          mode: 'signup',
          fullName: 'مستخدم جديد',
          email: 'bucket@test.com',
          password: 'StrongPassword123!',
        }),
      }),
    );
    expect(signupAfterReset.status).not.toBe(429);

    // Rate-limit DELETE logout bursts
    let lastDeleteStatus = 200;
    for (let i = 0; i < 35; i++) {
      const delRes = await DELETE(
        new Request('http://localhost:3000/api/session', {
          method: 'DELETE',
          headers: { 'x-forwarded-for': '198.51.100.200' },
        }),
      );
      lastDeleteStatus = delRes.status;
      if (lastDeleteStatus === 429) break;
    }
    expect(lastDeleteStatus).toBe(429);
  });
});

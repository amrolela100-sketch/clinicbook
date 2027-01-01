import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  redisCtor: vi.fn(),
  ratelimitCtor: vi.fn(),
  limitFn: vi.fn(),
}));

vi.mock('@upstash/redis', () => ({
  Redis: class MockRedis {
    constructor(opts: unknown) {
      mocks.redisCtor(opts);
    }
  },
}));

vi.mock('@upstash/ratelimit', () => {
  class MockRatelimit {
    constructor(opts: unknown) {
      mocks.ratelimitCtor(opts);
    }
    static tokenBucket = vi.fn(() => 'bucket');
    limit = mocks.limitFn;
  }
  return { Ratelimit: MockRatelimit };
});

import { limitHttpRequest, resetRateLimitClientsForTest } from '@/lib/http-rate-limit';
import { getClientIp } from '@/lib/rate-limit';

describe('Production HTTP Rate Limiter Client Caching & IP Extraction', () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimitClientsForTest();
    process.env = {
      ...savedEnv,
      NODE_ENV: 'production',
      CLINICBOOK_MODE: 'production',
      UPSTASH_REDIS_REST_URL: 'https://redis.example.test',
      UPSTASH_REDIS_REST_TOKEN: 'upstash-test-token-value',
      RATE_LIMIT_KEY_SECRET: 'a-very-long-rate-limit-hmac-secret-32chars',
    };
    mocks.limitFn.mockResolvedValue({
      success: true,
      limit: 5,
      remaining: 4,
      reset: Date.now() + 60_000,
      reason: 'ok',
    });
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it('reuses cached Redis and Ratelimit instances across requests and clears on reset', async () => {
    const req = new Request('https://clinicbook.test/api/test', {
      headers: { 'x-vercel-forwarded-for': '203.0.113.10' },
    });
    const policy = { limit: 5, windowMs: 60_000 };

    expect(await limitHttpRequest(req, '/api/test', policy)).toBeNull();
    expect(await limitHttpRequest(req, '/api/test', policy)).toBeNull();
    expect(mocks.redisCtor).toHaveBeenCalledTimes(1);
    expect(mocks.ratelimitCtor).toHaveBeenCalledTimes(1);

    resetRateLimitClientsForTest();
    expect(await limitHttpRequest(req, '/api/test', policy)).toBeNull();
    expect(mocks.redisCtor).toHaveBeenCalledTimes(2);
    expect(mocks.ratelimitCtor).toHaveBeenCalledTimes(2);
  });

  it('selects valid trusted proxy hop and rejects spoofed header values', () => {
    vi.stubEnv('VERCEL', '1');
    const vercelReq = new Request('https://clinicbook.test/api/test', {
      headers: { 'x-vercel-forwarded-for': '198.51.100.7, 203.0.113.2' },
    });
    expect(getClientIp(vercelReq)).toBe('198.51.100.7');

    const badVercelReq = new Request('https://clinicbook.test/api/test', {
      headers: { 'x-vercel-forwarded-for': 'spoofed, 198.51.100.7' },
    });
    expect(getClientIp(badVercelReq)).toBe('127.0.0.1');

    vi.stubEnv('VERCEL', '0');
    vi.stubEnv('TRUSTED_PROXY_HOPS', '1');
    const multiHopReq = new Request('https://clinicbook.test/api/test', {
      headers: { 'x-forwarded-for': 'spoofed, 198.51.100.7' },
    });
    expect(getClientIp(multiHopReq)).toBe('198.51.100.7');
    vi.unstubAllEnvs();
  });
});

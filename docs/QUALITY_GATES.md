# Quality gates

## What the repository enforces

| Gate | Command | Contract |
| --- | --- | --- |
| Formatting | `npx prettier --check .` | Prettier 3.9.10, repository `.prettierrc.json` |
| Types | `npm run typecheck` | `next typegen` then `tsc --noEmit`; generated route types are always current |
| Lint | `npm run lint` | ESLint 9 flat config, `next/core-web-vitals` + `next/typescript`, `--max-warnings 0` |
| Logic and coverage | `npm run test:coverage` | Vitest 5.1.0 with V8 coverage and enforced thresholds |
| Dependencies | `npm run audit` / `npm run audit:production` | Fails on high/critical advisories; CI also runs an advisory `moderate` audit |
| Production build | `npm run build` / `npm run test:production` | Optimized Next.js 15 production build (and loopback smoke suite in CI) |
| Database verification | `TEST_DATABASE_URL=... npm run test:postgres` | PostgreSQL 17: ordered application of all 28 migrations, RLS, concurrency, indexes, cron, healthcheck |
| Browser regression | `npm run test:e2e` | Playwright demo suite on an isolated database (run in CI) |

`npm run test:all` runs typecheck, lint and the coverage gate in one command.

## Coverage thresholds

`vitest.config.mts` measures `src/lib/**`, `src/app/api/**`,
`src/middleware.ts`, and `src/app/auth/callback/route.ts` with the V8 provider:

| Metric | Threshold | Observed on `audit/hardening-solid-refactor` |
| --- | --- | --- |
| Statements | 70% | 79.75% |
| Branches | 60% | 65.53% |
| Functions | 70% | 85.28% |
| Lines | 70% | 81.89% |

Only erased type declaration files are excluded: `src/lib/types.ts`,
`src/lib/supabase/database.types.ts`, `src/lib/agent/types.ts`,
`src/lib/services/agent/types.ts`, and `src/lib/services/actions/types.ts`. No
runtime module is excluded to raise a number.

## Lint policy

The flat config keeps the Next.js web-vitals and TypeScript rule sets and adds
explicit safety rules: `eqeqeq`, `no-debugger`, `no-eval`, `no-implied-eval`
and `no-new-func`. `@typescript-eslint/no-explicit-any` is enforced strictly
across **both** production code and `tests/**`. Only core `no-undef` is turned
off for TypeScript files because the TypeScript compiler resolves type-only
symbols.

## Dependency findings

- `next` and `eslint-config-next` aligned at `15.5.31`.
- `pg` moved to `devDependencies` (used only by `tests/postgres/*.ts`).
- `eslint` `9.39.5`, `@eslint/js` `9.39.5`, `@eslint/eslintrc` `3.3.7`,
  `globals` `16.5.0`.
- `@typescript-eslint/eslint-plugin` and `@typescript-eslint/parser` `8.79.0`
  (obsolete `minimatch` override removed).
- `semver` patched to `>= 7.8.6` resolving `GHSA-rfgr-cjwv-66j6`.
- `@vitest/coverage-v8` `5.1.0` matches Vitest `5.1.0`.
- `npm audit`, `npm audit --audit-level=moderate`, and
  `npm run audit:production` report **0 vulnerabilities**.

## Verification — 2027-01-01

| Check | Result |
| --- | --- |
| `npx prettier --check .` | Pass |
| `npm run typecheck` | Pass (0 errors) |
| `npm run lint` | Pass (0 errors, 0 warnings; strict `no-explicit-any` including `tests/**`) |
| `npm run test:coverage` | 313/313 tests across 28 files; 79.75% stmts / 65.53% branches / 85.28% funcs / 81.89% lines |
| `npm run audit:production` / `npm run audit` / `--audit-level=moderate` | 0 vulnerabilities |
| `npm run build` | Pass (Next.js 15.5.31) |
| Docker PostgreSQL 17 (`npm run test:postgres`) | All 28 migrations applied cleanly (including concurrent indexes); 50-way booking race (1 win / 49 excluded), RLS, audit immutability, quota RPCs, solo `clinic_owner`, cron, and `healthcheck()` (`20270101000002`) passed |

Playwright browser suites (`npm run test:e2e`, `npm run test:production`) were
not run locally in this container because no Chromium browser cache is
installed; both remain enforced in `.github/workflows/ci.yml`.

## Scope and limits

These gates describe local verification and CI behaviour for this repository.
They do not substitute for live Supabase Auth/Realtime testing, Upstash latency
checks, production backup/restore drills, or clinical validation.

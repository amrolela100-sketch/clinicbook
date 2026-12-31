# Demo-phase auth settings (temporary)

These are Supabase project settings, not code. They are set on the project for
the demo and **must be reversed before real users arrive**.

## Email confirmation is OFF

- Project: `nfahoditaaanhhdhcpii` (clinicbook)
- Where: Dashboard → Authentication → Sign In / Providers → Email → "Confirm email"
- State for the demo: **off**. Turned off on 2026-12-31.
- Why: the project sends from Supabase's built-in mailer, which is capped at
  **2 messages per hour for the whole project**. With confirmation on, every
  signup past those two fails with a rate-limit error, and so does every
  password reset and every clinic invitation. During the demo that reads as
  "the app is broken".
- Reversal: turn "Confirm email" back **on** as soon as custom SMTP is
  configured (Authentication → Emails → SMTP settings), or before the app is
  handed to real clinics, whichever comes first.

## What this does not fix

Invitations and password resets still go through the same capped mailer. A
clinic invitation that cannot be sent no longer blocks clinic creation (the
invitation is reported as pending and can be retried), but no invitation mail
will actually arrive until SMTP is configured.

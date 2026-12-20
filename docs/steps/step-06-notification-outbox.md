# Step 06 — Notification outbox (email/SMS, log-only sender)

**Goal:** When a guest is locked as next, the "you're next" message is also sent to their
optional email/phone via a notification outbox with a log-only sender — no real provider, no
cost, fully local. (MASTER.md §7 notifications, §8 privacy.)

**Depends on:** Step 05 (contact intake exists from step 02; template + window config from
step 05; lock trigger from step 04).

## Deliverables

1. `src/lib/notifications.ts` (pure functions + tests):
   - `renderNextMessage(template, responseWindowMinutes)`: substitutes `{{minutes}}`; when the
     window is null, renders the timing-free default ("You're next! Please make your way over
     to keep your place.") unless a custom template is set, in which case `{{minutes}}`
     renders empty.
   - `maskEmail(email)` → `j•••@domain.tld`; `maskPhone(phone)` → keeps country code + last 2
     digits, masks the rest. (Consolidate any masking built in step 05 into this module.)
2. **Sender abstraction:** a `NotificationSender` interface with a `send(message)` method and a
   default **LogSender** implementation: marks the outbox row `sent` (`sent_at = now`) and logs
   the rendered message server-side. No real network calls. Sender selected via
   `NOTIFICATION_SENDER` env (default `log`); real providers are deferred (MASTER.md §12) and
   must plug in without schema changes.
3. **Enqueue on lock:** in every lock-acquisition path (step-04 refresh, step-05 manual lock),
   after an entry becomes locked: if the entry has an email in `entry_contacts`, insert an
   outbox row (channel `email`); if a phone, channel `sms`; `rendered_text` from the venue
   template; recipient copied from the contact row; LogSender then marks them `sent`.
   Exactly once per lock acquisition. Browser/in-app notifications from step 04 are unchanged.
4. **Admin outbox view** (in `/admin`): recent messages — channel, **masked** recipient,
   rendered text, status, created-at. Full recipients never leave the server.
5. **Purge:** extend the step-05 purge helper so closing an entry also deletes its
   `notification_outbox` rows.
6. Tests: template rendering (default with window, null window, custom template with and
   without `{{minutes}}`); masking functions; repeated refresh runs do not duplicate outbox
   rows for the same lock acquisition.

## Acceptance criteria

- [ ] Locking a guest who left email + phone produces exactly two outbox rows, both `sent`,
  with the default message rendered including the minutes value.
- [ ] With `responseWindowMinutes = null`, the timing-free default message is rendered.
- [ ] A custom template ("Table ready, {{minutes}} min!") renders correctly.
- [ ] Admin outbox view shows masked recipients only; no full email/phone in any client
  response.
- [ ] Re-running the lock refresh does not create duplicate messages.
- [ ] No real SMS/email is sent and no provider keys are needed (log mode).
- [ ] `npm test` and `npx tsc --noEmit` pass.

## Out of scope

- Real providers (Twilio/Resend) — deferred, MASTER.md §12.
- Wait credits (step 07), tables mode (step 08).

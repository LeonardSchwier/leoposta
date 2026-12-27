# Undo Send

Asked for by the owner on 2026-12-08: after Send, a toast lets the user take
the message back for 30 seconds by default; the time is a preference.

- `POST /api/send` with `undoDelay` (1–120 s) stores the message like a
  scheduled one (`undo: true`, `scheduled` = now + delay) and answers
  `{ scheduledId, sendAt }`. A timer per message (`server/lib/timers.js`, the
  one module allowed to schedule; `timerModules` in `eslint.config.js`)
  sends it when it is due; the 30 s scheduler tick is the safety net after a
  restart. The message lives in `scheduled.json` until it went out, so
  closing the app or a sleep does not lose it.
- Undo: the app reads the whole message (`GET /scheduled/:id`), then cancels
  it (`DELETE /scheduled/:id`) and opens it in Compose. `DELETE` answers 409
  `already_sending` while the message is in flight, so Undo never claims
  success for a mail that goes out; the toast then says it is too late.
- Send Now: `POST /scheduled/:id/send-now` sends at once and answers when
  the server took it (409 if it is not pending any more).
- Not delayed: signed or encrypted mail (it cannot be stored for later yet),
  scheduled mail (it already waits), and messages queued by an offline browser. When the browser is online, the backend schedules the delay before contacting SMTP.
- Preference `undoSendSeconds` (`GET/PUT /api/preferences`, stored in
  `ui-state.json`): Off, 5, 10, 20, 30 (default) or 60 seconds; Preferences →
  General → Sending.
- Toast: "Sending “subject” in 30 s" with **Undo** and **Send Now** and a
  countdown bar (a CSS animation, still under reduced motion), for the configured delay unless another toast replaces it. The server deadline starts before the response reaches the browser.
- The real-stack fixture turns Undo Send off for every test, so the older
  journeys keep testing a direct send; `tests/e2e-real/undo-send.spec.ts`
  turns it on.

# acevo.gg HTML fixtures

Captured on 2026-11-23 from the **public** pages, without an account or cookies:

- `daily-races.html` — https://acevo.gg/daily-races (5 event cards)
- `event-27217.html` — https://acevo.gg/events/27217 (8 race rows: 6 upcoming, 2 finished)

The `csrf-token` meta value was replaced with `TEST_CSRF_TOKEN`. Nothing else was edited.

These fixtures are deliberately anonymous. Do not replace them with signed-in captures:
they would contain someone's registrations and session-specific markup.
Login-only markup (practice servers, registration form, race server) is covered by small
synthetic snippets in `tests/acevo.test.ts` instead.

Times in the pages are absolute, so the parser tests pass a fixed `now`
(`2026-11-23T12:00:00Z`) and stay deterministic as the fixtures age.

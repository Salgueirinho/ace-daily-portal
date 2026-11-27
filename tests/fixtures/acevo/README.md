# acevo.gg HTML fixtures

Captured on 2026-11-23 from the **public** pages, without an account or cookies:

- `daily-races.html` — https://acevo.gg/daily-races (5 event cards)
- `event-27217.html` — https://acevo.gg/events/27217 (8 race rows: 6 upcoming, 2 finished)

The `csrf-token` meta value was replaced with `TEST_CSRF_TOKEN`. Nothing else was edited.

These fixtures are deliberately anonymous. Do not replace them with signed-in captures:
they would contain someone's registrations and session-specific markup.
Login-only markup (practice servers, registration form, race server, the `/drivers/me/results`
history, the header's grid and safety rating in `profile-header.html`) is covered by small synthetic snippets or synthetic fixture pages instead.

Results fixtures are synthetic, with fake names and ids, and only mirror the public page
structure:

- `driver-results.html` — `/drivers/me/results` (3 finishes, page 1 of 2)
- `event-results.html` — `/events/27217/results?filter_class_id=…&race_id=…` (2-driver field)
- `event-standings.html` — `/events/27217/standings?filter_class_id=…` (2 rounds)

Times in the pages are absolute, so the parser tests pass a fixed `now`
(`2026-11-23T12:00:00Z`) and stay deterministic as the fixtures age.

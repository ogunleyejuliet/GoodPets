# Customer Session State Management

## Background: Before Implementation

Before this change, each customer-facing page kept its own copy of the signed-in
customer. `/auth`, `/auth/restore`, `/book` and the dashboard each read and wrote the
`goodpets_customer_session` entry in `sessionStorage` directly, then copied the result
into local React state. Each page also had its own logic for clearing the copy and for
revalidating it against `/api/auth/me`.

The server was already the authentication authority. The browser copy was only used to
show the customer's name and contact details and to restore the booking flow after a
sign-in.

## The Problem Found During the Audit

The browser copies could disagree. One page could still show Customer A while another
page, or another browser tab, had already switched to Customer B or signed out. The
duplication also made race handling inconsistent: a slow response for an older account
could arrive after a newer response and restore the wrong identity.

The booking draft was stored separately from the identity. A stale draft could therefore
survive an account switch and be reused for the next customer. The audit found this to
be a client consistency and privacy problem, not an authentication bypass. Server route
guards still rejected unauthorised requests.

## Decision

The customer session projection is now managed in one client-side Zustand store at
`src/stores/customer-session.ts`, using Zustand `5.1.0` pinned exactly.

The store holds only the customer profile fields the UI needs to display and restore:
`id`, `customerId`, `name`, `email`, optional `phone` and `role`. It also holds a
session status (`idle`, `unverified`, `authenticated` or `anonymous`), the time of the
last successful server validation, and hydration state.

This is a UI projection only. It is not an authentication or authorization authority.
Zustand is not required for authentication security and does not provide it. The server
session, role, active status and session version remain the source of truth on every
protected request.

## Why Zustand

Zustand gives the existing client components one shared read/write path without moving
the booking wizard or business data into global state. It has a small API, works with
the existing React 18.3.1 installation, and does not require another provider around the
application.

The important change is not the library. It is that storage, clearing, account-switch
protection and revalidation now follow one set of rules in one place.

## Was a Dedicated Library Genuinely Necessary?

No. GoodPets could have achieved the same result with a custom hook, React Context and
`useReducer`, or a small module with React's `useSyncExternalStore`. The audit identified
a need for central ownership and race-safe rules, not a need for a third-party state
library.

Zustand was selected because it provides that shared store with less wiring and without
adding another provider to the component tree. It is a reasonable implementation choice,
not a security requirement.

## React Context and useReducer Alternative

A Context provider placed in the root layout could hold the same state. A reducer would
handle hydrate, authenticated, profile update, clear and revalidation results. Helper
functions would still read and write `sessionStorage`, and an effect would still call
`/api/auth/me`.

That alternative would be equally safe if it implemented the same allow-list, clearing,
account-switch and sequence rules. It would require more provider plumbing and careful
memoisation to avoid unnecessary renders, but it would not need a third-party package.

## When GoodPets Would Genuinely Benefit From a Dedicated Library

A dedicated client-state library becomes more clearly justified when several unrelated
screens share more than the signed-in customer: for example, cached bookings, live
availability, assistant conversation state and staff queue state all needing coordinated
updates and invalidation. At that point, hand-written Context and reducers create enough
boilerplate that a dedicated library pays for itself.

For the current task, GoodPets has four session consumers plus booking-draft protection
and asynchronous revalidation. That is enough to make centralisation valuable, but not
enough to claim that Zustand was the only workable option.

## What the Store Manages

- The display projection of the customer: `id`, `customerId`, `name`, `email`, optional
  `phone` and `role`.
- Whether the projection is idle, unverified, authenticated or anonymous.
- The time of the last successful server validation.
- Hydration state.
- Actions for hydration, authenticated update, profile update, clearing and server
  revalidation.

It does not manage the booking wizard, pets, availability, prices, capacity, payments or
any other authoritative business data.

## Why the Server Remains the Source of Truth

The store cannot create a session, grant a role, load another customer's records, create
a booking or confirm a payment. The authentication cookie, database session,
`/api/auth/me`, `requireUser()`, route guards and server-side authorization checks still
decide every protected action.

The stored identity is treated as `unverified` until the server confirms it. A persisted
name or email is only a display hint and cannot be used as proof of identity. If the
server reports a confirmed invalid session, the projection is cleared; a network failure
does not clear it because a network failure is not proof that the session ended.

## What Changed

- `CustomerSessionHydrator` runs once in the root layout and restores the persisted
  projection from `sessionStorage`.
- Login and account restoration update the store only after the server reports success.
- Dashboard layout data, which is already server-validated, updates the store.
- Profile load and save results synchronise the projected name and optional phone.
- Logout clears the projection only after the server confirms sign-out. A network
  failure leaves the current UI state and session alone.
- Password reset, account deletion, confirmed `401` responses and account changes clear
  the projection.
- The booking wizard continues to use its existing local React state. It only reads the
  shared customer identity. The booking draft stays in its existing `sessionStorage`
  entry and is removed when the account changes or the session is cleared, so one
  customer's draft is not reused by another.
- Server revalidation through `/api/auth/me` is centralised in the store.
- Focus, visibility and page-show revalidation remain in place.

## Storage and Privacy Safeguards

Only the safe profile projection is persisted, in `sessionStorage` under
`goodpets_customer_session`. The store uses no `localStorage` and writes no cookies.

The store never persists passwords, one-time codes, reset codes, session tokens,
payment credentials or Paystack access codes. Stored objects are rebuilt from the
allow-listed fields, so unknown or sensitive fields that appear in older storage are
discarded during hydration.

Persisted identity is treated as `unverified` until the server confirms it. The browser
projection cannot grant access to data, change a role, create a booking or confirm a
payment. Those decisions continue to happen on the server.

The server renders no customer identity into the initial HTML. Hydration happens after
mount, so server rendering and the first client render use the same empty projection.
This avoids a hydration mismatch and avoids rendering a previously cached customer as if
that identity had already been validated.

## Revalidation and Races

Each revalidation call receives a monotonically increasing sequence number. A response
from an older request is discarded if a newer request has started, so an old response
cannot restore a previous account or clear a newer valid session.

The store distinguishes:

- a confirmed invalid session (`401` or an explicit unauthenticated response), which
  clears the projection;
- a network error, timeout or unexpected server response, which leaves the last known
  projection in place;
- a stale response, which is ignored;
- a successful validation, which updates the projection and records the validation
  time.

Signing in or explicitly clearing the session also advances the sequence, so an older
in-flight revalidation cannot later overwrite the newer state.

## Tests

The focused offline suite is `src/stores/customer-session.test.mts` and runs with
Node's built-in test runner:

```powershell
npm run test:state
```

It contains 18 tests covering hydration, login and restoration state updates, profile
synchronisation, logout and invalidation clearing, account switching, booking-draft
protection, successful revalidation, confirmed invalid sessions, transient network and
server errors, malformed responses, delayed-response ordering, invalidation of older
revalidations, and the absence of sensitive persisted fields.

Existing authentication, booking, dashboard, cross-tab, logout-failure and
account-deletion regression scripts were also run with mocked data. No live database,
migration, Paystack operation or external service was used.

## Manual Browser Walkthrough

Use two normal browser tabs and two existing test customer accounts. No developer tools
or debug logging are needed.

1. Sign in as Customer A and open `/book`.
2. Start a booking and note the selected service and pet.
3. In the second tab, sign out and sign in as Customer B.
4. Return to the first tab and click or focus the page so it regains focus.
5. Confirm that the page now shows Customer B, shows a visible account-change message,
   and no longer reuses Customer A's pet or booking selection.
6. Move between `/book` and `/dashboard` and confirm the same customer is shown.
7. Optionally, repeat with the network offline during sign-out and confirm the
   signed-in UI remains in place with the existing retry/error message.

Record only the visible browser behaviour. Do not record a developer-tools panel unless
the owner specifically wants technical evidence.

## Trade-offs and Additional Complexity

- Zustand adds a dependency and a small amount of library-specific knowledge.
- The hydrator adds a client lifecycle step that must remain free of server-render side
  effects.
- Race handling, storage validation and account-switch draft clearing are more code than
  the old per-page copies, but they replace duplicated rules with one tested path.
- The store boundary must be protected: booking, payment and other business data should
  stay out of it.
- Tests need to simulate storage and fetch failures because the store intentionally
  handles those cases.

## Limitations

The browser projection is best-effort. `sessionStorage` can be unavailable in restricted
contexts, in which case the server session still works but the immediate UI restore is
skipped. Clearing the projection on this device does not revoke a server session by
itself; server endpoints still enforce authentication, role, active status and session
version.

The first paint after a reload has no restored customer until the hydrator effect runs.
That empty pre-hydration state is generic, not another customer's cached identity, and
the server remains authoritative while revalidation completes.

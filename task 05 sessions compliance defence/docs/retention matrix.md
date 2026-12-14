# Good Pets Retention Matrix

## Document status

- Scope: Version One data retention, erasure, redaction, backup and restoration safeguards.
- Status: describes code paths implemented in this change plus owner-approved policy. It is not evidence that production data, scheduled jobs, migrations, backups or external-provider records have been verified or changed.
- No database connection, migration, seed, production job, backfill or external-provider call was used to produce this document.
- Monetary values remain integer kobo in NGN. No tax or fee is added.
- The approved retention job runs daily at `03:00 Africa/Lagos`; the account purge job runs at `02:00 Africa/Lagos`. Both use bounded batches and are registered in `/api/inngest`.
- The retention job uses batches of 100 and at most 5 batches per table per run. The account purge uses batches of 25, capped at 100, and isolates failures per account.

## Basis and caveats

- Account deletion is an erasure request with lawful-record exceptions. After the 30-day grace period the customer identity is anonymised, but financial and operational records needed for accounting, dispute handling, safety and audit are retained.
- Financial records are not auto-deleted. The approved policy position is a minimum accounting retention period of six years after the relevant year of assessment, based on Section 31(5) of the Nigeria Tax Administration Act 2025. This period remains subject to legal and accounting confirmation. Automatic deletion of financial records is prohibited. This document is not legal advice.
- No legal-hold field or workflow exists. If litigation, a regulator, Paystack dispute handling or another legal obligation requires preservation, the owner must suspend account purge and retention cleanup manually. This is a known limitation.
- The originally proposed service-data period was six calendar months. The owner has approved the implemented 183-day period instead of six calendar months. The 183-day period starts from the service end date for bookings with a closed status (`COMPLETED`, `NO_SHOW` or `EXPIRED`). A future end date or an active booking status protects the record even if the status is otherwise closed.
- Authentication does not use JWTs. The browser holds a 256-bit CSPRNG opaque session token; `Session.tokenHash` stores only its SHA-256 hash. `requireUser` looks the hash up in the database, checks fixed expiry (30 days for customers, 8 hours for staff), active/deletion/anonymisation state and `Session.sessionVersion == User.sessionVersion`. Global revocation increments `User.sessionVersion` and deletes the user's `Session` rows; older tokens then fail either the row lookup or the version check. Password reset and restoration also revoke globally.
- Customer-facing account deletion and restoration remain self-service. No new account-deletion flow was added.
- The `.agent/rules` files were not edited. Where their older wording conflicts with the owner-approved exceptions below, this document records the exception and the code implements it.

## Approved exceptions

- Full email authentication/account email logging is authorised. The implementation uses the 183-day terminal `EmailLog` cleanup described below; an earlier proposed 30-day authentication-log period is not enforced.
- Narrow redaction exceptions are authorised for account deletion and retention: booking pet snapshots, selected payment verification/gateway fields, Paystack access codes, handover notes, pickup-authorisation PII, support-request PII, and email-log PII.
- The exceptions do not authorise changing amounts, payment references, transaction dates, payment or booking statuses, capacity allocations or essential operational history.
- `AuditEvent` is append-only and is not edited or deleted by retention.

## Authentication and account data

| Model and significant columns | Category | Retention / trigger | Implemented mechanism | Basis and limitations |
|---|---|---|---|---|
| `User`: `id` | Opaque account identifier | Until account purge; booking/payment references may outlive it | Retained; never reused | Referential integrity and audit. Combined with retained records it may still allow correlation, so anonymisation is not irreversible deletion. |
| `User`: `customerId` | Customer identifier | 30-day deletion grace, then null | Account purge clears it | Prevents customer-ID re-use and direct identification. |
| `User`: `email` | Direct identifier | 30-day grace, then replaced with `deleted-<id>@anonymized.invalid` | Account purge | Restoration is impossible after purge. Email may remain at Paystack, SMTP, Inngest, hosting logs or backups as described below. |
| `User`: `emailVerified` | Verification timestamp | 30-day grace, then null | Account purge | No longer needed after erasure. |
| `User`: `passwordHash` | Authentication secret | 30-day grace, then null | Account purge | Prevents sign-in after purge. |
| `User`: `sessionVersion` | Session invalidation counter | Retained; incremented at global revocation, deletion request, restoration and purge | Request / restore / purge | Database-backed opaque sessions are versioned against this counter; an increment invalidates every older session. Password reset also revokes globally. |
| `User`: `name`, `phone` | Direct identifiers | 30-day grace, then null | Account purge | Contact details are not needed after erasure. |
| `User`: `role` | Security/operational classification | Retained | No change | Needed to prove the account was a CUSTOMER and prevent role confusion. |
| `User`: `isActive` | Account state | Set false at request; remains false at purge | Request / purge | Security and audit. |
| `User`: `deletionRequestedAt`, `scheduledPurgeAt`, `anonymizedAt` | Deletion lifecycle metadata | Retained; pending timestamps cleared on restoration; `anonymizedAt` is permanent | Request / restore / purge | Proves grace, eligibility and completion. Restoration is available only while `scheduledPurgeAt > now` and `anonymizedAt IS NULL`. |
| `User`: `createdAt`, `updatedAt` | Lifecycle timestamps | Retained | No change | Audit and operational evidence. |
| Unverified `User` rows | Stale account | 7 days after `createdAt` if no protected dependent records | Retention job deletes CUSTOMER rows with `emailVerified = NULL`, no deletion request, no anonymisation and no bookings, pets, support requests, conversations, closures, pickup authorisations, handover events, audit events or published knowledge documents. It first deletes that unverified user's temporary verification `EmailLog` rows, then deletes the user; sessions, auth tokens and outbox records cascade. | Prevents inactive unverified accounts lingering. Sign-up email logs are temporary, not booking/financial records. Other dependent records still block deletion and need separate handling. |
| `Session`: `id`, `userId`, `tokenHash`, `sessionVersion`, `expiresAt`, `lastActiveAt`, `createdAt` | Database-backed authentication session | 7 days after expiry | Retention job; deletion request and purge delete all sessions for the account | Raw session tokens are random opaque values, not JWTs; only the SHA-256 hash is stored. Customer sessions last 30 days and staff sessions 8 hours. `lastActiveAt` updates do not extend expiry. A session is rejected if expired, its `sessionVersion` no longer matches the user, or the account is inactive, deletion-pending or anonymised. |
| `AuthToken`: `id`, `userId`, `purpose`, `tokenHash`, `expiresAt`, `usedAt`, `createdAt` | One-time email token | 7 days after expiry or use | Retention job; purge deletes all tokens for the account | Tokens are hashed. Used and expired records have no further purpose. |
| `EmailOutbox`: `id`, `userId`, `tokenId`, `toEmail`, `encryptedPayload`, `status`, `attempts`, `lastError`, `scheduledAt`, `sentAt`, `createdAt`, `updatedAt` | Queued email delivery | `SENT` or terminal `FAILED` 7 days after delivery/failure; `PENDING`/`PROCESSING` never deleted by retention | Retention job requires `SENT` plus `sentAt` cutoff, or `FAILED` with `attempts >= 3` plus `updatedAt` cutoff | Prevents deleting retryable mail. Account deletion request already suppresses queued ordinary outbox records and purge deletes the account's outbox. Encrypted payload is cleared on successful delivery by existing workers. |

## Pets, services and bookings

| Model and significant columns | Category | Retention / trigger | Implemented mechanism | Basis and limitations |
|---|---|---|---|---|
| `Pet`: `id`, `ownerId`, `species`, `weightKg`, `archivedAt`, `createdAt`, `updatedAt` | Pet profile and service attributes | Customer profile data while account exists; unbooked pets deleted at purge; booked pets retained for booking references | Purge deletes unbooked pets; booked pets are retained/anonymised only when no active or future booking survives | `species`, `weightKg` and identifiers remain for service/pricing evidence. Retention of `weightKg` as pricing evidence is owner-approved where necessary; no weight redaction is implemented. Combined data may contribute to residual re-identification. |
| `Pet`: `name`, `breed`, `careNotes` | Pet identifiers and free text | Redacted at account purge after the 30-day grace when no active or future booking remains; active/future bookings defer redaction until service end plus 183 days | Purge redacts booked pets with no active or future booking; retention job later redacts pets owned by anonymised users when no active or future booking remains | Active-service care notes remain available to staff. Deferred records are not forgotten by the cleanup job. |
| `ServiceConfig`: `serviceType`, `defaultCapacity`, `slotTimes`, `opensAt`, `closesAt`, `updatedAt` | Business settings | Indefinite while the service operates | No deletion | No customer PII. Needed for capacity and service rules. |
| `PriceItem`: `id`, `priceKey`, `serviceType`, `species`, `groomingPackage`, `sizeTier`, `amountKobo`, `isActive`, `updatedAt` | Price data | Indefinite; active/inactive history retained | No deletion | Financial/pricing evidence. Prices must not be hard-coded or duplicated into assistant content. |
| `Closure`: `id`, `serviceType`, `startDate`, `endDate`, `message`, `createdById`, `createdAt` | Operational closure | Indefinite | No deletion | Operational history. `createdById` is a staff user reference, not customer contact data. |
| `CapacityUnit`: `id`, `serviceType`, `serviceDate`, `slotCode`, `capacity`, `reserved` | Capacity | Indefinite | No deletion | Capacity and audit evidence. No customer PII. |
| `Booking`: `id`, `reference`, `idempotencyKey`, `customerId`, `petId`, `serviceType`, `groomingPackage`, `slotCode`, `status`, `startDate`, `endDate`, `quantity`, `createdAt`, `updatedAt` | Service and financial record | Retained; not auto-deleted; the approved minimum six-year accounting period applies to financial fields | No financial deletion; account purge preserves status/dates/quantity/reference | Financial, dispute, safety and audit evidence. `customerId` points to the anonymised user. |
| `Booking`: `petNameSnapshot` | Pet identifier | Redact 183 days after the service end date for `COMPLETED`, `NO_SHOW` or `EXPIRED` bookings; at purge for the same closed records; active/future booking protected | Retention job and purge use closed status plus elapsed end date | Avoids deleting the booking. If an active booking protects the row, cleanup runs again later. |
| `Booking`: `petSpeciesSnapshot`, `petWeightKgSnapshot`, `sizeTierSnapshot` | Service/pricing attributes | Retained with booking | No redaction in this change | Needed to explain price and service. Retention of `petWeightKgSnapshot` and size tier as pricing evidence is owner-approved where necessary; no weight or size-tier redaction is implemented. Combined data may increase re-identification risk. |
| `Booking`: `unitPriceKobo`, `totalKobo`, `currency`, `holdExpiresAt`, `confirmedAt`, `rescheduleCount` | Money, hold and lifecycle | Retained | No change | Financial/contractual record. Amounts and currency are never altered by retention. |
| `BookingUnit`: `id`, `bookingId`, `capacityUnitId`, `releasedAt` | Capacity allocation | Retained | No deletion | Explains capacity holds and releases. No direct customer PII. |
| `PickupAuthorization`: `bookingId`, `method`, `status`, `grantedById`, `expiresAt`, `revokedAt`, `revokedById`, `createdAt` | Operational authorisation | Retained with booking | No deletion | Staff/user IDs and status are operational evidence. |
| `PickupAuthorization`: `fullName`, `phone`, `verificationNote`, `revocationNote` | Collector PII and free text | Redact 183 days after the service end date for `COMPLETED`, `NO_SHOW` or `EXPIRED` bookings; at purge for the same closed records; active/future booking protected | Retention job and purge | Preserves the authorisation record while removing contact details. Active services retain details for collection. |
| `HandoverEvent`: `id`, `bookingId`, `type`, `serviceDate`, `staffId`, `occurredAt`, `collectorType`, `authorizationId`, `idTypeChecked`, `latePickup`, `latePenaltyKobo` | Check-in/out and late-pickup record | Retained | No deletion | Operational, safety and dispute evidence. Only ID type is stored, never an ID number. Late-pickup money does not go through Paystack. |
| `HandoverEvent`: `note` | Free-text custody note | Redact 183 days after the service end date for `COMPLETED`, `NO_SHOW` or `EXPIRED` bookings; at purge for the same closed records; active/future booking protected | Retention job and purge | Notes may contain personal detail. Active services keep notes for staff handover. |

## Payments and provider events

| Model and significant columns | Category | Retention / trigger | Implemented mechanism | Basis and limitations |
|---|---|---|---|---|
| `Payment`: `id`, `bookingId`, `reference`, `amountKobo`, `currency`, `status`, `channel`, `paystackTransactionId`, `initiatedAt`, `paidAt`, `verifiedAt` | Financial transaction | Retained for at least six years after the relevant year of assessment under the approved Section 31(5) policy position; no automatic deletion | No deletion; account purge preserves these fields | Confirmation, reconciliation, duplicate-payment handling, accounting and dispute evidence. The minimum period remains subject to legal and accounting confirmation. Automatic financial deletion is prohibited. Financial retention can conflict with erasure. |
| `Payment`: `accessCode` | Paystack checkout secret | Not persisted for new payments; cleared when an attempt becomes terminal and at account purge | Payment service and purge | No code reads it. Existing legacy values may remain until the optional backfill or purge runs. |
| `Payment`: `verifySummary` | Raw provider verification payload | Minimal approved fields only for new payments; legacy values cleared at account purge; optional historical backfill prepared but not executed | `toMinimalPaymentVerification`; purge sets database null; dry-run script | New shape keeps only `id`, `status`, `reference`, `amount`, `currency`, `paid_at`, `channel`, normalised `gateway_response`. Raw customer/metadata/authorization/log content is not persisted. |
| `Payment`: `gatewayResponse` | Provider result text | Normalised for new terminal writes; cleared at account purge | Payment service and purge | Payment status remains the authoritative outcome. Normalisation avoids storing unnecessary provider free text. |
| `WebhookEvent`: `id`, `provider`, `dedupeKey`, `eventType`, `reference`, `payloadSummary`, `status`, `error`, `receivedAt`, `processedAt` | Provider event and dedupe | 90 days after receipt when terminal and no `INITIATED` payment uses the reference | Retention job | Supports duplicate-webhook defence and reconciliation. `INITIATED` payments protect the event from deletion. `payloadSummary` is already whitelisted by the webhook handler. Provider copies remain outside this database. |

## Support, email and audit

| Model and significant columns | Category | Retention / trigger | Implemented mechanism | Basis and limitations |
|---|---|---|---|---|
| `SupportRequest`: `id`, `reference`, `userId`, `bookingId`, `status`, `resolvedById`, `resolvedAt`, `createdAt` | Support record | Open until resolved; resolved records deleted 183 days after resolution unless the linked account is within a restorable deletion grace period | Retention job | Keeps unresolved operational follow-up. Account purge preserves the record but removes direct contact data. |
| `SupportRequest`: `email`, `name` | Requester contact | Resolved: redacted immediately at account purge; open: retained until resolution; resolved records deleted after 183 days | Purge redacts resolved records; retention deletes resolved records | Open requests need a way to reply. Once resolved, contact data has no further operational purpose. |
| `SupportRequest`: `message` | Free-text support content | Redacted immediately at account purge for both open and resolved requests; otherwise retained while open; resolved records deleted after 183 days | Purge replaces with `[redacted on account deletion]` | The owner explicitly rejected retaining the entire message merely because a request is open. The record/reference remains for support continuity. |
| `EmailLog`: `id`, `dedupeKey`, `template`, `userId`, `bookingId`, `status`, `attempts`, `providerMessageId`, `createdAt`, `sentAt` | Email delivery audit | Terminal records 183 days after creation; `PENDING` not deleted; restorable accounts skipped; unverified-account sign-up logs deleted with that account | Retention job; unverified-account cleanup; purge redacts all except a still-pending account-deletion confirmation | Email logging is an approved exception. `SENT` and `FAILED` with `attempts >= 4` are terminal. Other `FAILED` records can remain longer than 183 days because retry terminality is uncertain. |
| `EmailLog`: `toEmail`, `lastError`, `providerMessageId` | Recipient/error/provider PII | Redacted at account purge except a still-pending account-deletion confirmation; deleted with terminal log after 183 days | Purge and retention | The account-deletion confirmation is a temporary exception because it must reach the customer during deletion. It is scrubbed when sent or exhausted. |
| `AuditEvent`: `id`, `actorId`, `actorRole`, `action`, `entityType`, `entityId`, `before`, `after`, `note`, `createdAt` | Security and operational audit | Indefinite, append-only | No deletion or update; new event writes are PII-free | Required to prove sensitive actions. `actorId` may reference a retained/anonymised user. Audit history can preserve correlations, so erasure is not absolute. No legal-hold enforcement exists. |
| Account-deletion audit | Deletion evidence | Indefinite | Request and purge write PII-free events with counts/timestamps | Must not contain email, phone, name, password, token or raw support text. |

## Assistant and rate limiting

Approved policy: signed-in AI conversations may be retained for up to 12 months, subject to a continuing lawful purpose. The assistant feature is not implemented in this repository: there is no `/api/assistant` route, assistant module or conversation-creation code, and no code calculates a 12-month expiry. The implemented retention job only deletes `Conversation` and `Message` rows whose stored `expiresAt` has already elapsed. The database models are placeholders for the future feature; no runtime conversation data should exist yet. If the lawful purpose ends earlier, the affected conversation must be deleted earlier.

| Model and significant columns | Category | Retention / trigger | Implemented mechanism | Basis and limitations |
|---|---|---|---|---|
| `KnowledgeDocument`: `id`, `slug`, `title`, `draftBody`, `publishedBody`, `publishedVersion`, `publishedAt`, `publishedById`, `createdAt`, `updatedAt` | Business content | Retained while the business operates | No deletion | Drafts and published content are operator content. `publishedById` is a staff reference. No version-history feature exists in Version One. |
| `KnowledgeChunk`: `id`, `documentId`, `version`, `chunkIndex`, `heading`, `content`, `embedding`, `embeddingModel`, `createdAt` | RAG content and vector | Retained with the document/version | No deletion | Only published chunks are retrievable. Embeddings are stored in pgvector and are not customer PII. |
| `Conversation`: `id`, `userId`, `title`, `expiresAt`, `createdAt`, `updatedAt` | Assistant session | Approved policy: no more than 12 months while a lawful purpose continues; implemented cleanup deletes only after the stored `expiresAt` | Retention job; account purge deletes all account conversations | The assistant is currently unimplemented, so no code sets the 12-month period and there should be no runtime conversation data. The stored `expiresAt` is the only implemented cleanup trigger. |
| `Message`: `id`, `conversationId`, `role`, `content`, `outcome`, `sources`, `createdAt` | Assistant messages | Approved policy: no more than 12 months while a lawful purpose continues; deleted with the conversation | Cascading conversation deletion and purge | The assistant is currently unimplemented. Message text is not retained after conversation expiry. `sources` may reference published content, not private customer data. |
| `RateLimit`: `key`, `windowStart`, `count` | Abuse prevention | Delete when `windowStart` is older than 48 hours | Retention job and `cleanupExpiredRateLimits` | The previous cleanup used 24 hours. A 48-hour conservative cutoff avoids deleting a still-active rolling window. No schema migration was made. Keys are hashed/derived and must not contain raw email, IP or user IDs. |

## Migration metadata

| Table | Category | Retention | Implemented mechanism | Basis and limitations |
|---|---|---|---|---|
| `_prisma_migrations`: `id`, `checksum`, `finished_at`, `migration_name`, `logs`, `rolled_back_at`, `started_at`, `applied_steps_count` | Schema history | Indefinite | No deletion | Required to prove schema state and deployment history. `logs` must be reviewed before any future schema change; this change adds no migration. |

## Deletion vs anonymisation

- Account purge is anonymisation plus selective deletion, not a blanket delete. It deletes sessions, auth tokens, ordinary outbox, conversations and messages; deletes unbooked pets; anonymises the user; redacts closed-service pet names, pickup authorisations and handover notes; redacts support PII; redacts email logs except a pending deletion confirmation; and clears payment access codes, raw verification summaries and gateway text.
- Active services protect pet profiles, booking snapshots, pickup authorisations and handover notes. The retention job later redacts them once the service is closed and 183 days have passed.
- Restorable accounts are protected: user-linked cleanup skips accounts where `deletionRequestedAt` is set, `anonymizedAt` is null and `scheduledPurgeAt` is still in the future.
- Residual re-identification is possible through retained booking/payment references, amounts, dates, staff audit records, provider records, backups and logs. The business must not describe anonymisation as guaranteed irreversible deletion.
- The only historical payment redaction path is the optional owner-run script `scripts/sanitize-payment-verification-data.js`. It is dry-run by default, requires an explicit confirmation environment variable, refuses production by default, and was not executed.

## Backups and restoration

No repository configuration proves the production backup location, schedule, retention or restore procedure. The following is the required baseline, not a claim that it is implemented:

- Location: the managed PostgreSQL provider's encrypted backup storage for the production primary region. The provider and region must be recorded by the owner outside this repository.
- Schedule: at least one encrypted daily full backup plus point-in-time recovery where the provider supports it.
- Retention: backups should be retained long enough to meet the confirmed financial/legal period, including the approved minimum six-year period after the relevant year of assessment, but no longer than necessary. A provisional 30-day operational backup window is proposed; the owner must align it with accounting and legal advice.
- Restoration safeguards: restore into an isolated environment, not production. Re-running account purge and retention cleanup is necessary but insufficient. Neither job can discover a deletion request made after the backup was created: a full restore rolls back `deletionRequestedAt`, `scheduledPurgeAt`, `anonymizedAt`, session/token/outbox/conversation deletion and prior redactions. A separately maintained, protected deletion-reconciliation mechanism must record deletion requests and anonymisations in a store that survives the restore, be integrity-protected, and be applied to restored data before any access is allowed. Requests missing from the restored state must be re-applied. This mechanism is unimplemented.
- The primary database's append-only `AuditEvent` rows are not a substitute for the separate deletion reconciliation mechanism, because a full database restore can roll those events back as well.
- Backup copies are outside the application's deletion path. Provider-side deletion and backup expiry cannot be guaranteed by this code.
- Email, Paystack and Inngest copies are external to the database and may outlive account deletion. No provider deletion API or data-processing agreement was verified.

## External providers and residual copies

- Paystack processes customer email, payment references, amounts and transaction metadata. Test mode reduces live-money risk but does not remove provider-side records. No provider deletion automation exists.
- The SMTP provider and recipient mailboxes may retain delivered email, including deletion-confirmation messages and account email addresses. No provider-side deletion hook exists.
- Inngest stores event payloads. Email events can contain recipient email and, for account-deletion confirmation, the customer name. Inngest retention is not configured in this repository.
- Hosting, database and application logs are outside the retention service. They must be configured by the owner to avoid retaining raw identifiers.
- Sentry is not installed. If added, FR-047 scrubbing must be implemented before sending email, phone or message text.
- OpenAI is not installed. If added for the assistant, provider data handling and retention must be reviewed before sending customer content.

## Known limitations and owner decisions

1. No legal-hold field or workflow exists; preservation must be coordinated manually.
2. Financial records have no automated expiry. The approved policy position is a minimum six-year retention period after the relevant year of assessment under Section 31(5) of the Nigeria Tax Administration Act 2025, subject to legal and accounting confirmation. Any later deletion requires that confirmation and checks for disputes, reconciliation, Paystack dependencies and audit obligations. Automatic financial deletion is prohibited.
3. Email-log authentication logging is authorised, but the earlier proposed 30-day authentication-log retention is not enforced; the implemented terminal `EmailLog` cleanup uses 183 days.
4. `EmailLog` terminality is conservative: `FAILED` records with fewer than four attempts may remain beyond 183 days.
5. `User-unverified` cleanup refuses accounts with bookings, pets, open support records or other protected operational dependencies; those records need a separate owner decision. Temporary verification email logs are deleted with the unverified account.
6. The retention job and account purge have offline tests only. They were not run against a database in this change.
7. Payment backfill is prepared but not executed; legacy `verifySummary`/`accessCode` values may remain until an owner runs it or the account is purged.
8. The 48-hour rate-limit cleanup is a conservative no-migration choice. Existing data may remain longer than necessary until the job runs.
9. Backup location, schedule, retention and restore evidence are not verified in the repository. A protected deletion-reconciliation mechanism for restored backups is required but unimplemented.
10. External-provider records, backups and logs mean anonymisation is not equivalent to irreversible deletion everywhere.
11. Owner-approved decision: the 183-day service-data cutoff is accepted instead of the originally proposed six-calendar-month policy.
12. Owner-approved decision: retaining `Pet.weightKg` and `Booking.petWeightKgSnapshot` as pricing evidence is approved where necessary. No weight redaction is implemented.
13. The approved AI conversation policy is up to 12 months subject to a continuing lawful purpose. The assistant feature is unimplemented, and the current job only honours stored `expiresAt`; no code sets a 12-month expiry.

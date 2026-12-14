# Good Pets Privacy Notice — Superseded Draft

**DRAFT — DO NOT PUBLISH**  
**Version:** 0.8 — superseded  
**Last updated:** 13 December 2026

> **Warning.** This is an earlier draft kept for review. It contains a deliberately false deletion promise that must not be shown to customers. The current customer notice is `privacy.md`. This draft is not legal advice and is not proof of compliance with any law.

## 1. About this notice

Good Pets is a fictional pet-care business used for a portfolio project. It provides dog and cat grooming, daycare and boarding at one location in Victoria Island, Lagos, Nigeria.

**Privacy contact:** [OWNER TO CONFIRM]  
**Business address:** [OWNER TO CONFIRM]

## 2. What we collect

We collect:

- account details: name, email address, phone number, customer ID, password hash and account status;
- pet details: name, species, breed, weight, care notes and archive status;
- booking details: service, package, dates, slot, quantity, price, status, reference and booking snapshots;
- payment details: Paystack reference, transaction identifier, amount, currency, status, channel, payment times and a limited verification summary;
- pickup and handover details: the authorised person's name and phone number, authorisation status, the type of identification checked, check-in and check-out records and any late-pickup record;
- email delivery and security records: recipient address, template, delivery status, session token hash and one-time token hash;
- support details, if the support channel is used: name, email address, message, optional booking reference and status; and
- audit and security records for sensitive actions.

We do not store card numbers, CVV codes, bank credentials or identification numbers. Paystack processes card and bank details. The current application does not operate the AI assistant or a customer support submission screen.

## 3. Why we use it

We use personal data to create and secure accounts, manage pets, price and hold bookings, process and verify payment, confirm bookings, send transactional email, run the front desk, verify collectors, handle support requests, keep audit records and meet accounting, tax, dispute, safety and legal obligations.

We do not sell personal data or use it for advertising.

## 4. Who we share it with

We share data with Paystack for payments, our SMTP email provider for transactional email, Inngest for background jobs, our database and hosting providers, and the Pwned Passwords service for a privacy-preserving breached-password check. Only the first five characters of a locally computed SHA-1 password hash are sent to Pwned Passwords; the plaintext password and full hash are not sent.

We may also share data with professional advisers, auditors, payment-dispute handlers, authorities or a successor where needed for legal, accounting, safety or fraud purposes. Some providers may process data outside Nigeria. Their locations and transfer terms have not been verified in this repository.

## 5. Security and cookies

Passwords are stored as Argon2id hashes. Session tokens are opaque, stored as SHA-256 hashes and carried in an HTTP-only, SameSite=Lax cookie that is Secure in production. A customer session lasts 30 days and a staff session lasts 8 hours. The application also sets a signed deletion-confirmation cookie for one hour. The application code does not use advertising or analytics cookies.

We use rate limits, server-side owner and role checks, session revocation and restricted payment-data storage.

## 6. How long we keep data

We keep account data until deletion or purge. Unverified accounts may be deleted after 7 days if they have no protected records. Sessions are deleted 7 days after expiry, and used or expired authentication tokens are deleted 7 days after use or expiry. Email-outbox records are deleted 7 days after successful delivery, or after a failed delivery with at least three attempts.

Closed-service pet names, pickup-authorisation contact details and handover notes are redacted 183 days after the service end date. Terminal email logs are generally deleted 183 days after creation. Resolved support records are generally deleted 183 days after resolution. Webhook events are deleted after 90 days. Rate-limit records are deleted after 48 hours. These periods determine when records become eligible for cleanup; the daily job removes eligible records in batches and does not guarantee deletion at an exact time.

We retain bookings, payments and financial records for at least six years after the relevant year of assessment under our current policy position, subject to legal and accounting confirmation. We do not automatically delete financial records. Audit records are retained indefinitely.

The AI-assistant policy, if the assistant is introduced, is no more than 12 months while a lawful purpose continues. The assistant is not implemented, so no conversation data should exist yet.

## 7. Account deletion

A customer can request deletion from their profile by entering their current password and typing `DELETE`. The account is locked immediately, active sessions are signed out, unpaid holds are released, and the customer has 30 days to restore the account using their email address, customer ID and current password.

After the purge, we anonymise the account's identity and contact fields and delete or redact eligible records. We keep financial, booking, payment, capacity, handover and audit records where needed for accounting, disputes, safety or legal obligations. Active or future service records are protected until the service is complete.

**The deletion promise in this superseded draft was:**

> After the 30-day grace period, all your personal information will be permanently deleted from our systems, backups and external service providers.

This promise is not accurate. It is also inconsistent with the retention statements elsewhere in this draft.

## 8. Your choices and rights

You can review and correct your profile and pet information in your account. You can request account deletion from your profile. Depending on the law that applies, you may also have rights to access, correct, delete, restrict or object to processing, withdraw consent, receive portable data or complain to a regulator.

We do not currently offer a self-service data export. We may need to verify your identity before acting on a request. Some requests are limited by financial, accounting, safety, dispute, audit or legal retention obligations.

## 9. Children, changes and contact

The service is intended for adults and is not directed to children. We do not ask for a date of birth and do not knowingly collect children's personal data.

We may update this notice when the service, providers or legal requirements change. The version and date will change.

Use the privacy contact above for questions, requests or complaints. If the law gives you a right to complain to a regulator, you may contact the Nigeria Data Protection Commission or the relevant authority.

---

## How this promise was introduced

Privacy promises like this can be written when the author focuses on reassuring customers without checking what the application actually does. Using absolute words such as 'all' and 'permanently' without reviewing the database, retention obligations, backups and external providers turns an intended privacy commitment into a promise the system cannot fulfil.

## Why this draft must not be published

The promise is false because Good Pets keeps financial and operational records after account deletion, including booking, payment, capacity, handover and audit records that may be needed for accounting, disputes, safety or legal obligations. It is also false because retained data can still permit residual re-identification when combined with provider records, logs or backups, even after direct identifiers are anonymised. In addition, the backup deletion-reconciliation mechanism is unimplemented, and the retention practices of external providers have not been verified or shown to include automatic deletion. Publishing this sentence would therefore mislead customers about the scope and limits of deletion.

## Owner review note

This draft is deliberately defective and must not replace `privacy.md`. The confirmed public privacy contact, business address, legal entity details, provider locations, provider terms and backup arrangements are still required before publication.

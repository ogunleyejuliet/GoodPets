# Good Pets Privacy Notice

**Version:** 0.9 — owner review draft  
**Last updated:** 13 December 2026

> **Publication status.** Good Pets is a fictional pet-care business used for a portfolio project. This notice is not legal advice and is not a statement that the Nigeria Data Protection Act 2023 or any other law applies to this project or has been complied with. Before publication, the owner must confirm the privacy contact, the public business address, the legal entity details and the retention position, and must remove the owner-only notes at the end. The address, phone number and email currently shown on the website are placeholders.

## 1. Who we are

Good Pets provides dog and cat grooming, daycare and boarding at one location in Victoria Island, Lagos, Nigeria. Good Pets is responsible for the personal data described in this notice.

**Privacy contact:** [OWNER TO CONFIRM — privacy email address or request form]  
**Business address:** [OWNER TO CONFIRM — the website currently shows a placeholder address]  
**Legal entity and registration details:** [OWNER TO CONFIRM]

We have not appointed a data protection officer. If that changes, this notice will be updated.

## 2. The short version

- We collect the information needed to create and secure an account, manage pets, take and confirm bookings, process payment, send service email and keep business records.
- We do not store card numbers or bank account credentials. Paystack processes payment details.
- We do not sell personal data and do not use it for advertising.
- You can ask to delete your account from your profile. Deletion locks the account immediately and gives you 30 days to restore it. After that, we anonymise your identity and delete or redact eligible records, but we keep financial and operational records that we are entitled or required to keep.
- Some records may remain in backups and with external providers for a period. We cannot promise that every copy will be permanently deleted everywhere.
- The AI assistant is not currently available in this application. If it is introduced, this notice will be updated before conversation data is collected.

### Current implementation status

The customer account, pet profile, booking and payment flows, and account deletion and restoration are implemented. The current transactional emails are verification, welcome, password reset and account-deletion confirmation. Pickup authorisation, staff check-in and check-out, handover, support requests, and booking, reminder, pickup and staff-authorisation notifications are planned but not operational. The data model and retention rules anticipate these records, but no current customer or staff screen, API route or job collects or sends them. This notice will be updated before they are enabled.

## 3. Personal data we collect

### Account and contact data

- Full name, email address and phone number.
- A four-digit customer ID.
- Password hash, not your plaintext password.
- Account role and status, email verification state, session version and account-deletion state.
- Profile and account timestamps.

### Pet data

- Pet name, species, breed, weight and care notes.
- Archive status and timestamps.
- Booking snapshots of pet name, species, weight and applicable size tier.

### Booking and service data

- Service type, grooming package, slot, dates and quantity.
- Booking reference, status, price, currency, capacity hold and confirmation times.
- Reschedule count and the records needed to show what was booked and at what price.

### Payment data

- Paystack reference, transaction identifier, amount, currency, payment status and channel.
- Payment and verification timestamps.
- A limited, normalised summary of the Paystack verification response.
- We do not store card numbers, CVV codes or bank credentials. The code is designed not to retain new full Paystack customer and authorisation payloads. Records from earlier versions may remain until they are cleared by the purge or a backfill.

### Planned pickup, handover and support data (not currently collected)

If pickup authorisation, handover or support features are enabled, we may collect:

- the name, phone number and status of a person the customer authorises to collect a pet;
- the authorisation method, expiry, revocation information and staff verification notes;
- check-in and check-out records, collector type, the type of identification checked, late-pickup status and any late-pickup penalty recorded in cash;
- the type of identification checked only — we do not store the identification number; and
- support name, email address, message, optional booking reference and request status.

We do not create an account for an authorised pickup person. No current pickup authorisation, handover or support screen or route collects this data.

### Email and security data

- Recipient email address, email template, delivery status, attempts, provider message identifier and error information.
- Session token hashes, session expiry and last-active times.
- One-time verification and password-reset token hashes.
- Rate-limit keys derived with a secret key. The application does not store the raw email address or IP address in those keys.
- Security and audit records for sensitive actions.

### Technical data

Our hosting, database and security providers may process IP address, device and browser information, request metadata and error information in their logs. Those logs are outside the application's retention job and depend on the provider's configuration.

We do not knowingly collect special-category data. Please do not put unnecessary medical, financial or other sensitive information in free-text fields. Care notes should contain only what is needed to care for the pet.

## 4. How we collect personal data

- Directly from you when you create an account, verify your email, sign in, complete your profile, add a pet, book, pay or contact us.
- From your browser and our servers when you use the service.
- From Paystack when it returns a payment result or sends a webhook.
- From our email provider about delivery status.
- If the planned handover features are enabled, from staff when they record a check-in, check-out or pickup check.
- If pickup authorisation is enabled, from a customer when they provide an authorised pickup person's details.

We do not buy personal data.

## 5. Why we use personal data

We use personal data to:

- create and verify an account, sign you in, reset a password and keep sessions secure;
- store and manage pet profiles;
- price, hold, create, confirm and manage bookings;
- take payment, verify payment with Paystack, confirm a booking and reconcile payment outcomes;
- prevent duplicate payments, duplicate bookings and capacity abuse;
- send transactional email: currently verification, welcome, password reset and account-deletion confirmation, and, if enabled, booking, reminder, pickup and staff-authorisation notifications;
- if the planned handover features are enabled, verify collectors and record check-in and check-out;
- if support is enabled, handle support requests;
- maintain audit records and investigate security, fraud or operational issues;
- meet accounting, tax, dispute, safety and legal obligations; and
- operate, maintain and improve the service.

Payment verification is automated as part of the booking service. It does not make decisions about you beyond confirming or rejecting a payment result. We do not use personal data for automated profiling or advertising.

Where a lawful basis is required, the basis depends on the law that applies and the purpose. It may be the performance of a contract, compliance with a legal obligation, our legitimate interests in running and securing the service, or consent where we ask for it. This notice does not decide that any particular law applies.

We do not sell personal data. We do not currently send marketing email.

## 6. Who we share personal data with

We use service providers to run the service. They may process data on our instructions:

- **Paystack** for payment initiation, payment verification and webhook events. Paystack processes payment details under its own terms.
- **Our email delivery provider** for transactional email, configured through environment variables.
- **Inngest** for background jobs. Event payloads may include an email address and, for account-deletion confirmation, a customer name.
- **Our database and hosting providers** for storage, application hosting, security and logs.
- **Pwned Passwords (Have I Been Pwned)** at sign-up. The password is hashed locally with SHA-1, only the first five characters of that hash are sent over HTTPS, and the remaining characters are compared locally. The plaintext password and full hash are not sent to that service.
- **Professional advisers, auditors, insurers, payment-dispute handlers and authorities** where needed for legal, accounting, safety or fraud purposes, or where the law requires it.
- **A successor or acquirer** if the business is transferred, subject to appropriate safeguards.

We do not sell personal data.

Some providers may process data outside Nigeria. Where required, we will use appropriate safeguards for those transfers. Provider locations and transfer mechanisms must be confirmed before publication.

## 7. Cookies and similar technologies

The application sets:

- **A session cookie** (`goodpets_session`) after sign-in. It is HTTP-only, SameSite=Lax and Secure in production. A customer session lasts 30 days; a staff session lasts 8 hours. It contains an opaque session token, and the database stores only a hash of that token.
- **A deletion-confirmation cookie** (`goodpets_deletion_confirmation`) after an account-deletion request. It is HTTP-only, SameSite=Lax and Secure in production, contains a signed scheduled purge date, and expires after one hour.

The application code does not use advertising cookies, analytics cookies or pixels, and does not use browser local storage for account data. Hosting and security providers may set their own infrastructure cookies or process request logs under their terms. This notice will be updated if analytics or advertising tools are added.

## 8. How we protect personal data

We use:

- Argon2id password hashing;
- one-time token hashes for email verification and password reset;
- opaque session tokens with only a SHA-256 hash stored in the database;
- fixed session expiry and server-side revocation after password reset, account deletion, restoration and other security events;
- server-side role, owner and active-account checks on protected requests;
- rate limits on abuse-prone endpoints;
- HTTPS and HTTP-only, SameSite, Secure-in-production cookies;
- restricted storage of payment data, with no card or bank credentials retained;
- audit records for sensitive actions; and
- access controls for staff and managers.

No method of transmission or storage is completely secure. If a security incident affects personal data, we will investigate and take the steps required by the law that applies.

## 9. How long we keep personal data

We keep data only for the period needed for the purpose for which it was collected, the service, security, disputes, accounting and legal obligations. These periods determine when a record becomes eligible for cleanup; they are not exact deletion timestamps. A daily job removes or redacts eligible records in bounded batches, and a record may remain longer if a job fails, a dependency protects it, or a copy sits in a backup or provider system. The current policy is:

| Data | Current retention position |
|---|---|
| Account profile | Until account deletion. The account is locked immediately on request and remains restorable for 30 days. After that, identity and contact fields are anonymised. |
| Unverified account | Deleted after 7 days if it has no protected bookings, pets, support records or other operational dependencies. |
| Sessions and one-time tokens | Sessions are deleted 7 days after expiry. Used or expired authentication tokens are deleted 7 days after use or expiry. Deletion and purge also remove them immediately. |
| Queued email | Email-outbox records are deleted 7 days after successful delivery, or after a failed delivery with at least three attempts. The encrypted payload is cleared after successful delivery. Pending or retryable records are not deleted by the retention job. |
| Email delivery logs | Terminal logs are generally deleted 183 days after creation. Failed logs with fewer than four attempts may remain longer because retry terminality is uncertain. A pending account-deletion confirmation is kept until sent or exhausted. |
| Closed-service pet and booking snapshots | Pet names in closed service records are redacted 183 days after the service end date. Species, weight and size-tier snapshots may be kept as pricing evidence. |
| Pickup authorisation and handover notes | Names, phone numbers, verification notes and free-text handover notes are redacted 183 days after the end of a closed service. The authorisation and handover records themselves are retained. |
| Bookings, payments and financial records | Retained for at least six years after the relevant year of assessment under our current policy position, subject to legal and accounting confirmation. We do not automatically delete financial records. |
| Capacity, prices, closures and service settings | Retained while needed to operate and explain the service. |
| Support records | Open requests are retained until resolved. Resolved records are generally deleted 183 days after resolution. Account deletion redacts the message and, for resolved requests, the contact data. |
| Webhook events | Deleted 90 days after receipt once terminal and no initiated payment still depends on them. |
| Rate-limit records | Deleted when the rate-limit window is older than 48 hours. |
| Audit records | Retained indefinitely in an append-only record. |
| AI conversations | If the assistant is introduced, the policy is no more than 12 months while a lawful purpose continues. The assistant is not implemented, no 12-month expiry is set by code, and no conversation data should exist yet. |

Retention rules for pickup authorisation, handover and support apply only if those planned features are enabled; no such records should exist yet.

The 183-day period runs from the service end date for bookings with a closed status. A future service date or an active booking protects the related data until the service is finished and the period has passed.

A restorable account is protected: user-linked cleanup skips it while the deletion grace period is running.

### Backups and provider copies

Backups, provider records and logs sit outside the application's ordinary deletion and retention jobs. Our current code does not have a deletion-reconciliation mechanism that can re-apply a deletion request after a backup is restored. External providers may also keep records under their own terms. We therefore cannot promise that every copy of personal data will be permanently deleted everywhere.

## 10. Account deletion and restoration

### Requesting deletion

A customer can request deletion from their profile. The request requires the current password and typing `DELETE` as confirmation. We then:

- lock the account immediately;
- sign out active sessions and invalidate authentication tokens;
- stop ordinary queued email;
- release unpaid capacity holds; and
- keep confirmed bookings, payment records and operational records under the retention rules.

Confirmed bookings are not cancelled and no refund is created. Staff and manager accounts cannot use self-service deletion.

### Grace period and restoration

The account remains restorable for 30 days. During that period, the customer can use the restore page with their email address, four-digit customer ID and current password. Restoration cancels the pending deletion and starts a new session.

After the grace period, restoration is no longer possible. The scheduled purge anonymises the account's identity and contact fields and deletes or redacts eligible records. Financial, booking, payment, capacity and audit records may be retained, together with handover records if that planned feature has been enabled. Active or future service records are protected until the service is complete.

### What purge does

The purge deletes sessions, authentication tokens, ordinary email-outbox records and, if present, conversations and messages; deletes unbooked pets; anonymises the user; redacts closed-service pet names and, if present, pickup-authorisation contact data and handover notes; redacts support messages and, for resolved requests, support contact data if those records exist; redacts most email-log recipient data; and clears payment access codes, raw verification summaries and gateway text.

It does not delete all records. In particular, it does not delete financial records, booking history, payment history, capacity history or audit records. Residual re-identification may be possible by combining retained records, provider data, backups or logs. Anonymisation is not a guarantee of irreversible deletion.

## 11. Your choices and rights

You can review and correct your profile and pet information in your account. You can request account deletion from your profile.

Depending on the law that applies, you may also have the right to:

- ask for access to personal data we hold about you;
- ask us to correct inaccurate data;
- ask us to delete data (subject to our retention obligations);
- ask us to restrict or object to certain processing;
- withdraw consent where we rely on consent;
- receive data in a portable format where that right applies; and
- complain to a data-protection regulator.

We do not currently offer a self-service data export. A request can be made through the privacy contact once confirmed. We may need to verify your identity before acting. Some requests will be limited by financial, accounting, safety, dispute, audit or legal retention obligations.

If pickup authorisation is enabled and you are an authorised pickup person, we may not have an account for you. You can contact the customer who authorised you or use the privacy contact to ask about the limited data held about you.

To exercise a right or ask a question, use the privacy contact in section 1. This notice does not create a right that the applicable law does not provide.

## 12. Children

The service is intended for adults and is not directed to children. We do not ask for a date of birth and do not knowingly collect children's personal data. If you believe a child has provided personal data, contact us so that we can review and remove it where appropriate.

## 13. Changes to this notice

We may update this notice when the service, providers or legal requirements change. The version and date at the top will change. If a change materially affects how we use personal data, we will provide a prominent notice or contact affected customers where appropriate. Continued use after an update does not override any right you have under applicable law.

## 14. Contact and complaints

Use the privacy contact in section 1 for questions, requests or complaints.

If the Nigeria Data Protection Act 2023 or another law gives you a right to complain to a regulator, you may contact the Nigeria Data Protection Commission or the relevant authority. We ask that you contact us first so that we can try to resolve the issue.

---

## Owner-only notes — remove before publication

These notes are not part of the customer notice. They record unresolved facts and implementation limits.

### Must be confirmed before publication

1. **Privacy contact:** no confirmed privacy email address or request channel exists. The website shows `info@goodpets.ng` as a placeholder.
2. **Business address:** no confirmed public address exists. The website shows `14 Plot 12, Victoria Island, Lagos` as a placeholder.
3. **Legal entity:** the website footer shows `Good Pets Ltd`, but legal registration details are not confirmed.
4. **Financial retention:** the six-year position is based on Section 31(5) of the Nigeria Tax Administration Act 2025 and still requires legal and accounting confirmation.
5. **Backups:** production backup location, schedule, retention and restore procedure are not verified in this repository.
6. **Providers and transfers:** the email provider, database provider, hosting provider, their locations, their data-processing terms and any international transfer safeguards are not verified here.
7. **Legal applicability:** PRD open question OQ-31 leaves Nigerian data-protection obligations unresolved. This notice must not be described as proof of compliance.

### Current implementation facts

- Email delivery uses SMTP through Nodemailer. It does **not** use Resend.
- OpenAI is not installed. There is no assistant route or assistant module.
- Sentry is not installed.
- There is no customer support submission route or assistant conversation-creation route.
- The payment integration is Paystack test mode.
- The retention implementation uses 183 days for the approved service-data period. The owner approved 183 days instead of six calendar months.
- The owner approved retaining `Pet.weightKg` and `Booking.petWeightKgSnapshot` as pricing evidence.
- The earlier proposed 30-day authentication-log retention is not enforced. Terminal email logs use 183 days.
- The approved AI-conversation policy is up to 12 months subject to a continuing lawful purpose, but no code sets a 12-month expiry and the assistant is not implemented.
- No backup deletion-reconciliation mechanism exists.
- External-provider deletion hooks do not exist.
- The retention matrix is at `task 05 sessions compliance defence/docs/retention-matrix.md`.

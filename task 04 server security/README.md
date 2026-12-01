# Task 4 — The Server Is the Source of Truth

## GoodPets — Server Security and Data Integrity

### 1. Overview

This submission documents the implementation of server-side security and data integrity controls for GoodPets, a pet-care booking application.

The objective of Task 4 is to ensure that the server, rather than the client, remains the authority for validating requests, enforcing business rules, protecting user accounts, controlling access, and maintaining reliable application data.

The work covers database integrity, authentication security, input validation, rate limiting, compromised-password checks, email verification, background email processing, and security documentation.

### 2. Technology Stack

- **Application:** Next.js 14 App Router
- **Runtime:** Node.js
- **Language:** TypeScript
- **Database:** PostgreSQL
- **ORM:** Prisma 6
- **Password hashing:** Argon2id
- **Validation:** Zod
- **Email delivery:** Nodemailer and Gmail SMTP over TLS
- **Background processing:** Inngest
- **Payment integration:** Paystack

### 3. Security and Data Integrity Implementation

The following areas were addressed during Task 4:

1. **Database schema design:** Documented the database models, relationships, constraints, and indexes required to preserve data integrity.
2. **Database migrations:** Applied and verified deliberate database migrations, including checks for required columns and schema drift.
3. **Password security:** Implemented Argon2id password hashing rather than fast general-purpose hashing.
4. **Input normalization:** Applied consistent normalization and trimming to relevant authentication inputs.
5. **Server-side validation:** Used Zod validation to enforce authentication requirements on the server.
6. **Business-rule enforcement:** Ensured that important application rules are enforced server-side rather than relying on frontend restrictions.
7. **Rate limiting:** Implemented request limits to reduce abuse of sensitive endpoints.
8. **Compromised-password checks:** Integrated privacy-preserving password breach checking.
9. **Email verification:** Implemented verification codes and tokens with expiration and reuse protection.
10. **Background email processing:** Implemented Inngest jobs and an email outbox with retries, recovery, and direct fallback processing.
11. **Email communication:** Implemented verification and welcome email templates, including the customer's Customer ID in the welcome email.
12. **Security documentation:** Documented security controls considered but deferred, together with their reasons and future adoption triggers.

### 4. Supporting Documentation

The submission includes the following technical documents:

| File | Purpose |
|---|---|
| `schema.md` | Database schema specification |
| `migrations.md` | Migration process and verification |
| `hashing.md` | Password hashing implementation |
| `validation-placement.md` | Client-side and server-side validation responsibilities |
| `rate-limiting.md` | Rate-limiting implementation |
| `breach-check.md` | Compromised-password checking |
| `verification-design.md` | Email verification design |
| `email-copy.md` | Email templates and content |
| `not-implemented.md` | Deferred security controls and adoption triggers |
| `defects.md` | Identified defects and their status |
| `docs/interview-answers.md` | Responses to the 19 Task 4 interview questions |

### 5. Evidence

The `evidence/` directory contains the numbered evidence files required for Task 4.

It is organised using the assignment's evidence numbering:

- `01`–`23`: Compulsory evidence.
- `24`: Optional walkthrough evidence, if submitted.

The evidence includes database and migration verification, authentication and validation tests, security checks, rate-limiting results, email delivery tests, and the synchronous-versus-background email timing comparison.

### 6. Email Processing and Reliability

GoodPets uses an email outbox to persist email delivery work before processing it.

When Inngest is available, email delivery is handled asynchronously by background workers. When event dispatch is unavailable, the application can use its direct processing fallback.

The implementation also includes database-backed delivery coordination, retry handling, recovery of stranded outbox records, and encrypted email payload handling.

Evidence 18 records the measured difference between synchronous and background signup response times.

### 7. Deferred Security Controls

Some additional controls were evaluated but deliberately deferred from the current release.

These are documented in `docs/not-implemented.md`, together with their security purpose, reasons for deferral, and conditions that would justify future adoption.

### 8. Running the Application

To run the application locally:

1. Install the project dependencies.
2. Configure the required environment variables using the project's environment example.
3. Ensure PostgreSQL is running and the configured database is accessible.
4. Apply the required Prisma migrations.
5. Start the Next.js development server.

Background email processing requires the Inngest development server or an appropriately configured Inngest deployment.

**Security note:** Actual environment secrets, database credentials, SMTP credentials, payment secret keys, and authentication secrets must remain in environment configuration and must not be committed to the repository.

### 9. Conclusion

Task 4 strengthens GoodPets by making the server the source of truth for security-sensitive operations and application data.

The implementation introduces stronger password protection, server-side validation, controlled request access, database integrity safeguards, secure email verification, and reliable background email processing.

The accompanying documentation and numbered evidence provide the technical explanation and verification records for the work completed.
-- WARNING: This schema is for context only and is not meant to be run.
-- Table order and constraints may not be valid for execution.

CREATE TABLE auth.users (
  instance_id uuid,
  id uuid NOT NULL,
  aud character varying,
  role character varying,
  email character varying,
  encrypted_password character varying,
  email_confirmed_at timestamp with time zone,
  invited_at timestamp with time zone,
  confirmation_token character varying,
  confirmation_sent_at timestamp with time zone,
  recovery_token character varying,
  recovery_sent_at timestamp with time zone,
  email_change_token_new character varying,
  email_change character varying,
  email_change_sent_at timestamp with time zone,
  last_sign_in_at timestamp with time zone,
  raw_app_meta_data jsonb,
  raw_user_meta_data jsonb,
  is_super_admin boolean,
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  phone text DEFAULT NULL::character varying UNIQUE,
  phone_confirmed_at timestamp with time zone,
  phone_change text DEFAULT ''::character varying,
  phone_change_token character varying DEFAULT ''::character varying,
  phone_change_sent_at timestamp with time zone,
  confirmed_at timestamp with time zone DEFAULT LEAST(email_confirmed_at, phone_confirmed_at),
  email_change_token_current character varying DEFAULT ''::character varying,
  email_change_confirm_status smallint DEFAULT 0 CHECK (email_change_confirm_status >= 0 AND email_change_confirm_status <= 2),
  banned_until timestamp with time zone,
  reauthentication_token character varying DEFAULT ''::character varying,
  reauthentication_sent_at timestamp with time zone,
  is_sso_user boolean NOT NULL DEFAULT false,
  deleted_at timestamp with time zone,
  is_anonymous boolean NOT NULL DEFAULT false,
  CONSTRAINT users_pkey PRIMARY KEY (id)
);
CREATE TABLE auth.refresh_tokens (
  instance_id uuid,
  id bigint NOT NULL DEFAULT nextval('auth.refresh_tokens_id_seq'::regclass),
  token character varying UNIQUE,
  user_id character varying,
  revoked boolean,
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  parent character varying,
  session_id uuid,
  CONSTRAINT refresh_tokens_pkey PRIMARY KEY (id),
  CONSTRAINT refresh_tokens_session_id_fkey FOREIGN KEY (session_id) REFERENCES auth.sessions(id)
);
CREATE TABLE auth.instances (
  id uuid NOT NULL,
  uuid uuid,
  raw_base_config text,
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  CONSTRAINT instances_pkey PRIMARY KEY (id)
);
CREATE TABLE auth.audit_log_entries (
  instance_id uuid,
  id uuid NOT NULL,
  payload json,
  created_at timestamp with time zone,
  ip_address character varying NOT NULL DEFAULT ''::character varying,
  CONSTRAINT audit_log_entries_pkey PRIMARY KEY (id)
);
CREATE TABLE auth.schema_migrations (
  version character varying NOT NULL,
  CONSTRAINT schema_migrations_pkey PRIMARY KEY (version)
);
CREATE TABLE auth.identities (
  provider_id text NOT NULL,
  user_id uuid NOT NULL,
  identity_data jsonb NOT NULL,
  provider text NOT NULL,
  last_sign_in_at timestamp with time zone,
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  email text DEFAULT lower((identity_data ->> 'email'::text)),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  CONSTRAINT identities_pkey PRIMARY KEY (id),
  CONSTRAINT identities_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id)
);
CREATE TABLE auth.sessions (
  id uuid NOT NULL,
  user_id uuid NOT NULL,
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  factor_id uuid,
  aal USER-DEFINED,
  not_after timestamp with time zone,
  refreshed_at timestamp without time zone,
  user_agent text,
  ip inet,
  tag text,
  oauth_client_id uuid,
  refresh_token_hmac_key text,
  refresh_token_counter bigint,
  scopes text CHECK (char_length(scopes) <= 4096),
  CONSTRAINT sessions_pkey PRIMARY KEY (id),
  CONSTRAINT sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id),
  CONSTRAINT sessions_oauth_client_id_fkey FOREIGN KEY (oauth_client_id) REFERENCES auth.oauth_clients(id)
);
CREATE TABLE auth.mfa_factors (
  id uuid NOT NULL,
  user_id uuid NOT NULL,
  friendly_name text,
  factor_type USER-DEFINED NOT NULL,
  status USER-DEFINED NOT NULL,
  created_at timestamp with time zone NOT NULL,
  updated_at timestamp with time zone NOT NULL,
  secret text,
  phone text,
  last_challenged_at timestamp with time zone UNIQUE,
  web_authn_credential jsonb,
  web_authn_aaguid uuid,
  last_webauthn_challenge_data jsonb,
  CONSTRAINT mfa_factors_pkey PRIMARY KEY (id),
  CONSTRAINT mfa_factors_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id)
);
CREATE TABLE auth.mfa_challenges (
  id uuid NOT NULL,
  factor_id uuid NOT NULL,
  created_at timestamp with time zone NOT NULL,
  verified_at timestamp with time zone,
  ip_address inet NOT NULL,
  otp_code text,
  web_authn_session_data jsonb,
  CONSTRAINT mfa_challenges_pkey PRIMARY KEY (id),
  CONSTRAINT mfa_challenges_auth_factor_id_fkey FOREIGN KEY (factor_id) REFERENCES auth.mfa_factors(id)
);
CREATE TABLE auth.mfa_amr_claims (
  session_id uuid NOT NULL,
  created_at timestamp with time zone NOT NULL,
  updated_at timestamp with time zone NOT NULL,
  authentication_method text NOT NULL,
  id uuid NOT NULL,
  CONSTRAINT mfa_amr_claims_pkey PRIMARY KEY (id),
  CONSTRAINT mfa_amr_claims_session_id_fkey FOREIGN KEY (session_id) REFERENCES auth.sessions(id)
);
CREATE TABLE auth.sso_providers (
  id uuid NOT NULL,
  resource_id text CHECK (resource_id = NULL::text OR char_length(resource_id) > 0),
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  disabled boolean,
  CONSTRAINT sso_providers_pkey PRIMARY KEY (id)
);
CREATE TABLE auth.sso_domains (
  id uuid NOT NULL,
  sso_provider_id uuid NOT NULL,
  domain text NOT NULL CHECK (char_length(domain) > 0),
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  CONSTRAINT sso_domains_pkey PRIMARY KEY (id),
  CONSTRAINT sso_domains_sso_provider_id_fkey FOREIGN KEY (sso_provider_id) REFERENCES auth.sso_providers(id)
);
CREATE TABLE auth.saml_providers (
  id uuid NOT NULL,
  sso_provider_id uuid NOT NULL,
  entity_id text NOT NULL UNIQUE CHECK (char_length(entity_id) > 0),
  metadata_xml text NOT NULL CHECK (char_length(metadata_xml) > 0),
  metadata_url text CHECK (metadata_url = NULL::text OR char_length(metadata_url) > 0),
  attribute_mapping jsonb,
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  name_id_format text,
  CONSTRAINT saml_providers_pkey PRIMARY KEY (id),
  CONSTRAINT saml_providers_sso_provider_id_fkey FOREIGN KEY (sso_provider_id) REFERENCES auth.sso_providers(id)
);
CREATE TABLE auth.saml_relay_states (
  id uuid NOT NULL,
  sso_provider_id uuid NOT NULL,
  request_id text NOT NULL CHECK (char_length(request_id) > 0),
  for_email text,
  redirect_to text,
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  flow_state_id uuid,
  CONSTRAINT saml_relay_states_pkey PRIMARY KEY (id),
  CONSTRAINT saml_relay_states_sso_provider_id_fkey FOREIGN KEY (sso_provider_id) REFERENCES auth.sso_providers(id),
  CONSTRAINT saml_relay_states_flow_state_id_fkey FOREIGN KEY (flow_state_id) REFERENCES auth.flow_state(id)
);
CREATE TABLE auth.flow_state (
  id uuid NOT NULL,
  user_id uuid,
  auth_code text,
  code_challenge_method USER-DEFINED,
  code_challenge text,
  provider_type text NOT NULL,
  provider_access_token text,
  provider_refresh_token text,
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  authentication_method text NOT NULL,
  auth_code_issued_at timestamp with time zone,
  invite_token text,
  referrer text,
  oauth_client_state_id uuid,
  linking_target_id uuid,
  email_optional boolean NOT NULL DEFAULT false,
  CONSTRAINT flow_state_pkey PRIMARY KEY (id)
);
CREATE TABLE auth.one_time_tokens (
  id uuid NOT NULL,
  user_id uuid NOT NULL,
  token_type USER-DEFINED NOT NULL,
  token_hash text NOT NULL CHECK (char_length(token_hash) > 0),
  relates_to text NOT NULL,
  created_at timestamp without time zone NOT NULL DEFAULT now(),
  updated_at timestamp without time zone NOT NULL DEFAULT now(),
  expires_at timestamp with time zone,
  CONSTRAINT one_time_tokens_pkey PRIMARY KEY (id),
  CONSTRAINT one_time_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id)
);
CREATE TABLE auth.oauth_clients (
  id uuid NOT NULL,
  client_secret_hash text,
  registration_type USER-DEFINED NOT NULL,
  redirect_uris text NOT NULL,
  grant_types text NOT NULL,
  client_name text CHECK (char_length(client_name) <= 1024),
  client_uri text CHECK (char_length(client_uri) <= 2048),
  logo_uri text CHECK (char_length(logo_uri) <= 2048),
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  deleted_at timestamp with time zone,
  client_type USER-DEFINED NOT NULL DEFAULT 'confidential'::auth.oauth_client_type,
  token_endpoint_auth_method text NOT NULL CHECK (token_endpoint_auth_method = ANY (ARRAY['client_secret_basic'::text, 'client_secret_post'::text, 'none'::text])),
  CONSTRAINT oauth_clients_pkey PRIMARY KEY (id)
);
CREATE TABLE auth.oauth_authorizations (
  id uuid NOT NULL,
  authorization_id text NOT NULL UNIQUE,
  client_id uuid NOT NULL,
  user_id uuid,
  redirect_uri text NOT NULL CHECK (char_length(redirect_uri) <= 2048),
  scope text NOT NULL CHECK (char_length(scope) <= 4096),
  state text CHECK (char_length(state) <= 4096),
  resource text CHECK (char_length(resource) <= 2048),
  code_challenge text CHECK (char_length(code_challenge) <= 128),
  code_challenge_method USER-DEFINED,
  response_type USER-DEFINED NOT NULL DEFAULT 'code'::auth.oauth_response_type,
  status USER-DEFINED NOT NULL DEFAULT 'pending'::auth.oauth_authorization_status,
  authorization_code text UNIQUE CHECK (char_length(authorization_code) <= 255),
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  expires_at timestamp with time zone NOT NULL DEFAULT (now() + '00:03:00'::interval),
  approved_at timestamp with time zone,
  nonce text CHECK (char_length(nonce) <= 255),
  CONSTRAINT oauth_authorizations_pkey PRIMARY KEY (id),
  CONSTRAINT oauth_authorizations_client_id_fkey FOREIGN KEY (client_id) REFERENCES auth.oauth_clients(id),
  CONSTRAINT oauth_authorizations_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id)
);
CREATE TABLE auth.oauth_consents (
  id uuid NOT NULL,
  user_id uuid NOT NULL,
  client_id uuid NOT NULL,
  scopes text NOT NULL CHECK (char_length(scopes) <= 2048),
  granted_at timestamp with time zone NOT NULL DEFAULT now(),
  revoked_at timestamp with time zone,
  CONSTRAINT oauth_consents_pkey PRIMARY KEY (id),
  CONSTRAINT oauth_consents_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id),
  CONSTRAINT oauth_consents_client_id_fkey FOREIGN KEY (client_id) REFERENCES auth.oauth_clients(id)
);
CREATE TABLE auth.oauth_client_states (
  id uuid NOT NULL,
  provider_type text NOT NULL,
  code_verifier text,
  created_at timestamp with time zone NOT NULL,
  CONSTRAINT oauth_client_states_pkey PRIMARY KEY (id)
);
CREATE TABLE auth.custom_oauth_providers (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  provider_type text NOT NULL CHECK (provider_type = ANY (ARRAY['oauth2'::text, 'oidc'::text])),
  identifier text NOT NULL UNIQUE CHECK (identifier ~ '^[a-z0-9][a-z0-9:-]{0,48}[a-z0-9]$'::text),
  name text NOT NULL CHECK (char_length(name) >= 1 AND char_length(name) <= 100),
  client_id text NOT NULL CHECK (char_length(client_id) >= 1 AND char_length(client_id) <= 512),
  client_secret text NOT NULL,
  acceptable_client_ids ARRAY NOT NULL DEFAULT '{}'::text[],
  scopes ARRAY NOT NULL DEFAULT '{}'::text[],
  pkce_enabled boolean NOT NULL DEFAULT true,
  attribute_mapping jsonb NOT NULL DEFAULT '{}'::jsonb,
  authorization_params jsonb NOT NULL DEFAULT '{}'::jsonb,
  enabled boolean NOT NULL DEFAULT true,
  email_optional boolean NOT NULL DEFAULT false,
  issuer text CHECK (issuer IS NULL OR char_length(issuer) >= 1 AND char_length(issuer) <= 2048),
  discovery_url text CHECK (discovery_url IS NULL OR char_length(discovery_url) <= 2048),
  skip_nonce_check boolean NOT NULL DEFAULT false,
  cached_discovery jsonb,
  discovery_cached_at timestamp with time zone,
  authorization_url text CHECK (authorization_url IS NULL OR authorization_url ~~ 'https://%'::text),
  token_url text CHECK (token_url IS NULL OR token_url ~~ 'https://%'::text),
  userinfo_url text CHECK (userinfo_url IS NULL OR userinfo_url ~~ 'https://%'::text),
  jwks_uri text CHECK (jwks_uri IS NULL OR jwks_uri ~~ 'https://%'::text),
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  custom_claims_allowlist ARRAY NOT NULL DEFAULT '{}'::text[],
  CONSTRAINT custom_oauth_providers_pkey PRIMARY KEY (id)
);
CREATE TABLE auth.webauthn_credentials (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  credential_id bytea NOT NULL,
  public_key bytea NOT NULL,
  attestation_type text NOT NULL DEFAULT ''::text,
  aaguid uuid,
  sign_count bigint NOT NULL DEFAULT 0,
  transports jsonb NOT NULL DEFAULT '[]'::jsonb,
  backup_eligible boolean NOT NULL DEFAULT false,
  backed_up boolean NOT NULL DEFAULT false,
  friendly_name text NOT NULL DEFAULT ''::text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  last_used_at timestamp with time zone,
  CONSTRAINT webauthn_credentials_pkey PRIMARY KEY (id),
  CONSTRAINT webauthn_credentials_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id)
);
CREATE TABLE auth.webauthn_challenges (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid,
  challenge_type text NOT NULL CHECK (challenge_type = ANY (ARRAY['signup'::text, 'registration'::text, 'authentication'::text])),
  session_data jsonb NOT NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  expires_at timestamp with time zone NOT NULL,
  CONSTRAINT webauthn_challenges_pkey PRIMARY KEY (id),
  CONSTRAINT webauthn_challenges_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id)
);
CREATE TABLE auth.scim_users (
  id uuid NOT NULL,
  sso_provider_id uuid NOT NULL,
  user_id uuid,
  resource jsonb NOT NULL,
  user_name text NOT NULL DEFAULT lower((resource ->> 'userName'::text)),
  external_id text DEFAULT (resource ->> 'externalId'::text),
  active boolean NOT NULL DEFAULT COALESCE(((resource ->> 'active'::text))::boolean, true),
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  deleted_at timestamp with time zone,
  CONSTRAINT scim_users_pkey PRIMARY KEY (id),
  CONSTRAINT scim_users_sso_provider_id_fkey FOREIGN KEY (sso_provider_id) REFERENCES auth.sso_providers(id),
  CONSTRAINT scim_users_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id)
);
CREATE TABLE auth.scim_tokens (
  id uuid NOT NULL,
  sso_provider_id uuid NOT NULL,
  token_hash text NOT NULL CHECK (token_hash ~ '^[0-9a-f]{64}$'::text),
  prefix text NOT NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  expires_at timestamp with time zone,
  revoked_at timestamp with time zone,
  last_used_at timestamp with time zone,
  CONSTRAINT scim_tokens_pkey PRIMARY KEY (id),
  CONSTRAINT scim_tokens_sso_provider_id_fkey FOREIGN KEY (sso_provider_id) REFERENCES auth.sso_providers(id)
);
CREATE TABLE auth.mfa_recovery_code_sets (
  id uuid NOT NULL,
  user_id uuid NOT NULL UNIQUE,
  mfa_factor_id uuid NOT NULL UNIQUE,
  failed_verification_count integer NOT NULL DEFAULT 0 CHECK (failed_verification_count >= 0),
  verification_locked_until timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT mfa_recovery_code_sets_pkey PRIMARY KEY (id),
  CONSTRAINT mfa_recovery_code_sets_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id),
  CONSTRAINT mfa_recovery_code_sets_mfa_factor_id_fkey FOREIGN KEY (mfa_factor_id) REFERENCES auth.mfa_factors(id)
);
CREATE TABLE auth.mfa_recovery_codes (
  id uuid NOT NULL,
  mfa_recovery_code_set_id uuid NOT NULL,
  code_hash text NOT NULL,
  consumed_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT mfa_recovery_codes_pkey PRIMARY KEY (id),
  CONSTRAINT mfa_recovery_codes_mfa_recovery_code_set_id_fkey FOREIGN KEY (mfa_recovery_code_set_id) REFERENCES auth.mfa_recovery_code_sets(id)
);
-- WARNING: This schema is for context only and is not meant to be run.
-- Table order and constraints may not be valid for execution.

CREATE TABLE public._prisma_migrations (
  id character varying NOT NULL,
  checksum character varying NOT NULL,
  finished_at timestamp with time zone,
  migration_name character varying NOT NULL,
  logs text,
  rolled_back_at timestamp with time zone,
  started_at timestamp with time zone NOT NULL DEFAULT now(),
  applied_steps_count integer NOT NULL DEFAULT 0,
  CONSTRAINT _prisma_migrations_pkey PRIMARY KEY (id)
);
CREATE TABLE public.User (
  id text NOT NULL,
  email text NOT NULL,
  emailVerified timestamp without time zone,
  passwordHash text,
  sessionVersion integer NOT NULL DEFAULT 1,
  name text,
  phone text,
  role USER-DEFINED NOT NULL DEFAULT 'CUSTOMER'::"Role",
  isActive boolean NOT NULL DEFAULT true,
  anonymizedAt timestamp without time zone,
  createdAt timestamp without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt timestamp without time zone NOT NULL,
  customerId character varying,
  CONSTRAINT User_pkey PRIMARY KEY (id)
);
CREATE TABLE public.AuthToken (
  id text NOT NULL,
  userId text NOT NULL,
  purpose USER-DEFINED NOT NULL,
  tokenHash text NOT NULL,
  expiresAt timestamp without time zone NOT NULL,
  usedAt timestamp without time zone,
  createdAt timestamp without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT AuthToken_pkey PRIMARY KEY (id),
  CONSTRAINT AuthToken_userId_fkey FOREIGN KEY (userId) REFERENCES public.User(id)
);
CREATE TABLE public.Pet (
  id text NOT NULL,
  ownerId text NOT NULL,
  name text NOT NULL,
  species USER-DEFINED NOT NULL,
  breed text,
  weightKg numeric,
  careNotes text,
  archivedAt timestamp without time zone,
  createdAt timestamp without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt timestamp without time zone NOT NULL,
  CONSTRAINT Pet_pkey PRIMARY KEY (id),
  CONSTRAINT Pet_ownerId_fkey FOREIGN KEY (ownerId) REFERENCES public.User(id)
);
CREATE TABLE public.ServiceConfig (
  serviceType USER-DEFINED NOT NULL,
  defaultCapacity integer NOT NULL,
  slotTimes ARRAY,
  opensAt text NOT NULL DEFAULT '08:00'::text,
  closesAt text NOT NULL DEFAULT '20:00'::text,
  updatedAt timestamp without time zone NOT NULL,
  CONSTRAINT ServiceConfig_pkey PRIMARY KEY (serviceType)
);
CREATE TABLE public.PriceItem (
  id text NOT NULL,
  priceKey text NOT NULL,
  serviceType USER-DEFINED NOT NULL,
  species USER-DEFINED,
  groomingPackage USER-DEFINED,
  sizeTier USER-DEFINED,
  amountKobo integer NOT NULL,
  isActive boolean NOT NULL DEFAULT true,
  updatedAt timestamp without time zone NOT NULL,
  CONSTRAINT PriceItem_pkey PRIMARY KEY (id)
);
CREATE TABLE public.Closure (
  id text NOT NULL,
  serviceType USER-DEFINED,
  startDate date NOT NULL,
  endDate date NOT NULL,
  message text,
  createdById text NOT NULL,
  createdAt timestamp without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT Closure_pkey PRIMARY KEY (id),
  CONSTRAINT Closure_createdById_fkey FOREIGN KEY (createdById) REFERENCES public.User(id)
);
CREATE TABLE public.CapacityUnit (
  id text NOT NULL,
  serviceType USER-DEFINED NOT NULL,
  serviceDate date NOT NULL,
  slotCode text NOT NULL,
  capacity integer NOT NULL,
  reserved integer NOT NULL DEFAULT 0,
  CONSTRAINT CapacityUnit_pkey PRIMARY KEY (id)
);
CREATE TABLE public.Booking (
  id text NOT NULL,
  reference text NOT NULL,
  idempotencyKey text NOT NULL,
  customerId text NOT NULL,
  petId text NOT NULL,
  serviceType USER-DEFINED NOT NULL,
  groomingPackage USER-DEFINED,
  slotCode text,
  status USER-DEFINED NOT NULL DEFAULT 'PENDING_PAYMENT'::"BookingStatus",
  startDate date NOT NULL,
  endDate date NOT NULL,
  quantity integer NOT NULL,
  petNameSnapshot text NOT NULL,
  petSpeciesSnapshot USER-DEFINED NOT NULL,
  petWeightKgSnapshot numeric,
  sizeTierSnapshot USER-DEFINED,
  unitPriceKobo integer NOT NULL,
  totalKobo integer NOT NULL,
  currency text NOT NULL DEFAULT 'NGN'::text,
  holdExpiresAt timestamp without time zone,
  confirmedAt timestamp without time zone,
  rescheduleCount integer NOT NULL DEFAULT 0,
  createdAt timestamp without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt timestamp without time zone NOT NULL,
  CONSTRAINT Booking_pkey PRIMARY KEY (id),
  CONSTRAINT Booking_customerId_fkey FOREIGN KEY (customerId) REFERENCES public.User(id),
  CONSTRAINT Booking_petId_fkey FOREIGN KEY (petId) REFERENCES public.Pet(id)
);
CREATE TABLE public.BookingUnit (
  id text NOT NULL,
  bookingId text NOT NULL,
  capacityUnitId text NOT NULL,
  releasedAt timestamp without time zone,
  CONSTRAINT BookingUnit_pkey PRIMARY KEY (id),
  CONSTRAINT BookingUnit_bookingId_fkey FOREIGN KEY (bookingId) REFERENCES public.Booking(id),
  CONSTRAINT BookingUnit_capacityUnitId_fkey FOREIGN KEY (capacityUnitId) REFERENCES public.CapacityUnit(id)
);
CREATE TABLE public.Payment (
  id text NOT NULL,
  bookingId text NOT NULL,
  reference text NOT NULL,
  amountKobo integer NOT NULL,
  currency text NOT NULL DEFAULT 'NGN'::text,
  status USER-DEFINED NOT NULL DEFAULT 'INITIATED'::"PaymentStatus",
  channel text,
  paystackTransactionId text,
  accessCode text,
  gatewayResponse text,
  verifySummary jsonb,
  initiatedAt timestamp without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  paidAt timestamp without time zone,
  verifiedAt timestamp without time zone,
  CONSTRAINT Payment_pkey PRIMARY KEY (id),
  CONSTRAINT Payment_bookingId_fkey FOREIGN KEY (bookingId) REFERENCES public.Booking(id)
);
CREATE TABLE public.WebhookEvent (
  id text NOT NULL,
  provider text NOT NULL DEFAULT 'paystack'::text,
  dedupeKey text NOT NULL,
  eventType text NOT NULL,
  reference text,
  payloadSummary jsonb NOT NULL,
  status USER-DEFINED NOT NULL DEFAULT 'RECEIVED'::"WebhookStatus",
  error text,
  receivedAt timestamp without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  processedAt timestamp without time zone,
  CONSTRAINT WebhookEvent_pkey PRIMARY KEY (id)
);
CREATE TABLE public.PickupAuthorization (
  id text NOT NULL,
  bookingId text NOT NULL,
  fullName text NOT NULL,
  phone text NOT NULL,
  method USER-DEFINED NOT NULL,
  verificationNote text,
  status USER-DEFINED NOT NULL DEFAULT 'ACTIVE'::"AuthStatus",
  grantedById text NOT NULL,
  expiresAt timestamp without time zone NOT NULL,
  revokedAt timestamp without time zone,
  revokedById text,
  revocationNote text,
  createdAt timestamp without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT PickupAuthorization_pkey PRIMARY KEY (id),
  CONSTRAINT PickupAuthorization_bookingId_fkey FOREIGN KEY (bookingId) REFERENCES public.Booking(id),
  CONSTRAINT PickupAuthorization_grantedById_fkey FOREIGN KEY (grantedById) REFERENCES public.User(id),
  CONSTRAINT PickupAuthorization_revokedById_fkey FOREIGN KEY (revokedById) REFERENCES public.User(id)
);
CREATE TABLE public.HandoverEvent (
  id text NOT NULL,
  bookingId text NOT NULL,
  type USER-DEFINED NOT NULL,
  serviceDate date NOT NULL,
  staffId text NOT NULL,
  occurredAt timestamp without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  collectorType USER-DEFINED,
  authorizationId text,
  idTypeChecked USER-DEFINED,
  latePickup boolean NOT NULL DEFAULT false,
  latePenaltyKobo integer,
  note text,
  CONSTRAINT HandoverEvent_pkey PRIMARY KEY (id),
  CONSTRAINT HandoverEvent_bookingId_fkey FOREIGN KEY (bookingId) REFERENCES public.Booking(id),
  CONSTRAINT HandoverEvent_staffId_fkey FOREIGN KEY (staffId) REFERENCES public.User(id),
  CONSTRAINT HandoverEvent_authorizationId_fkey FOREIGN KEY (authorizationId) REFERENCES public.PickupAuthorization(id)
);
CREATE TABLE public.SupportRequest (
  id text NOT NULL,
  reference text NOT NULL,
  userId text,
  email text NOT NULL,
  name text NOT NULL,
  message text NOT NULL,
  bookingId text,
  status USER-DEFINED NOT NULL DEFAULT 'OPEN'::"SupportStatus",
  resolvedById text,
  resolvedAt timestamp without time zone,
  createdAt timestamp without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT SupportRequest_pkey PRIMARY KEY (id),
  CONSTRAINT SupportRequest_userId_fkey FOREIGN KEY (userId) REFERENCES public.User(id),
  CONSTRAINT SupportRequest_resolvedById_fkey FOREIGN KEY (resolvedById) REFERENCES public.User(id),
  CONSTRAINT SupportRequest_bookingId_fkey FOREIGN KEY (bookingId) REFERENCES public.Booking(id)
);
CREATE TABLE public.EmailLog (
  id text NOT NULL,
  dedupeKey text NOT NULL,
  template USER-DEFINED NOT NULL,
  toEmail text NOT NULL,
  userId text,
  bookingId text,
  status USER-DEFINED NOT NULL DEFAULT 'PENDING'::"EmailStatus",
  attempts integer NOT NULL DEFAULT 0,
  providerMessageId text,
  lastError text,
  createdAt timestamp without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  sentAt timestamp without time zone,
  CONSTRAINT EmailLog_pkey PRIMARY KEY (id),
  CONSTRAINT EmailLog_userId_fkey FOREIGN KEY (userId) REFERENCES public.User(id),
  CONSTRAINT EmailLog_bookingId_fkey FOREIGN KEY (bookingId) REFERENCES public.Booking(id)
);
CREATE TABLE public.AuditEvent (
  id text NOT NULL,
  actorId text,
  actorRole USER-DEFINED,
  action text NOT NULL,
  entityType text NOT NULL,
  entityId text NOT NULL,
  before jsonb,
  after jsonb,
  note text,
  createdAt timestamp without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT AuditEvent_pkey PRIMARY KEY (id),
  CONSTRAINT AuditEvent_actorId_fkey FOREIGN KEY (actorId) REFERENCES public.User(id)
);
CREATE TABLE public.KnowledgeDocument (
  id text NOT NULL,
  slug text NOT NULL,
  title text NOT NULL,
  draftBody text NOT NULL,
  publishedBody text,
  publishedVersion integer NOT NULL DEFAULT 0,
  publishedAt timestamp without time zone,
  publishedById text,
  createdAt timestamp without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt timestamp without time zone NOT NULL,
  CONSTRAINT KnowledgeDocument_pkey PRIMARY KEY (id),
  CONSTRAINT KnowledgeDocument_publishedById_fkey FOREIGN KEY (publishedById) REFERENCES public.User(id)
);
CREATE TABLE public.KnowledgeChunk (
  id text NOT NULL,
  documentId text NOT NULL,
  version integer NOT NULL,
  chunkIndex integer NOT NULL,
  heading text,
  content text NOT NULL,
  embedding USER-DEFINED NOT NULL,
  embeddingModel text NOT NULL,
  createdAt timestamp without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT KnowledgeChunk_pkey PRIMARY KEY (id),
  CONSTRAINT KnowledgeChunk_documentId_fkey FOREIGN KEY (documentId) REFERENCES public.KnowledgeDocument(id)
);
CREATE TABLE public.Conversation (
  id text NOT NULL,
  userId text NOT NULL,
  title text,
  expiresAt timestamp without time zone NOT NULL,
  createdAt timestamp without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt timestamp without time zone NOT NULL,
  CONSTRAINT Conversation_pkey PRIMARY KEY (id),
  CONSTRAINT Conversation_userId_fkey FOREIGN KEY (userId) REFERENCES public.User(id)
);
CREATE TABLE public.Message (
  id text NOT NULL,
  conversationId text NOT NULL,
  role USER-DEFINED NOT NULL,
  content text NOT NULL,
  outcome USER-DEFINED,
  sources jsonb,
  createdAt timestamp without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT Message_pkey PRIMARY KEY (id),
  CONSTRAINT Message_conversationId_fkey FOREIGN KEY (conversationId) REFERENCES public.Conversation(id)
);
CREATE TABLE public.RateLimit (
  key text NOT NULL,
  windowStart timestamp without time zone NOT NULL,
  count integer NOT NULL DEFAULT 0,
  CONSTRAINT RateLimit_pkey PRIMARY KEY (key)
); -- WARNING: This schema is for context only and is not meant to be run.
-- Table order and constraints may not be valid for execution.

CREATE TABLE realtime.messages (
  topic text NOT NULL,
  extension text NOT NULL,
  payload jsonb,
  event text,
  private boolean DEFAULT false,
  updated_at timestamp without time zone NOT NULL DEFAULT timezone('utc'::text, clock_timestamp()),
  inserted_at timestamp without time zone NOT NULL DEFAULT timezone('utc'::text, clock_timestamp()),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  binary_payload bytea,
  skip_broadcast boolean NOT NULL DEFAULT false,
  expires_at timestamp without time zone,
  CONSTRAINT messages_pkey PRIMARY KEY (id, inserted_at)
);
CREATE TABLE realtime.schema_migrations (
  version bigint NOT NULL,
  inserted_at timestamp without time zone DEFAULT now(),
  CONSTRAINT schema_migrations_pkey PRIMARY KEY (version)
);
CREATE TABLE realtime.subscription (
  id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
  subscription_id uuid NOT NULL,
  entity regclass NOT NULL,
  filters ARRAY NOT NULL DEFAULT '{}'::realtime.user_defined_filter[],
  claims jsonb NOT NULL,
  claims_role regrole NOT NULL DEFAULT realtime.to_regrole((claims ->> 'role'::text)),
  created_at timestamp without time zone NOT NULL DEFAULT timezone('utc'::text, now()),
  action_filter text DEFAULT '*'::text CHECK (action_filter = ANY (ARRAY['*'::text, 'INSERT'::text, 'UPDATE'::text, 'DELETE'::text])),
  selected_columns ARRAY,
  CONSTRAINT subscription_pkey PRIMARY KEY (id)
); -- WARNING: This schema is for context only and is not meant to be run.
-- Table order and constraints may not be valid for execution.

CREATE TABLE storage.migrations (
  id integer NOT NULL,
  name character varying NOT NULL UNIQUE,
  hash character varying NOT NULL,
  executed_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT migrations_pkey PRIMARY KEY (id)
);
CREATE TABLE storage.buckets (
  id text NOT NULL,
  name text NOT NULL,
  owner uuid,
  created_at timestamp with time zone DEFAULT now(),
  updated_at timestamp with time zone DEFAULT now(),
  public boolean DEFAULT false,
  avif_autodetection boolean DEFAULT false,
  file_size_limit bigint,
  allowed_mime_types ARRAY,
  owner_id text,
  type USER-DEFINED NOT NULL DEFAULT 'STANDARD'::storage.buckettype,
  versioning_status text NOT NULL DEFAULT 'DISABLED'::text CHECK (versioning_status = ANY (ARRAY['DISABLED'::text, 'ENABLED'::text, 'SUSPENDED'::text])),
  lifecycle_configuration jsonb CHECK (lifecycle_configuration IS NULL OR jsonb_typeof(lifecycle_configuration) = 'object'::text AND lifecycle_configuration ? 'rules'::text AND
CASE
    WHEN jsonb_typeof(lifecycle_configuration -> 'rules'::text) = 'array'::text THEN jsonb_array_length(lifecycle_configuration -> 'rules'::text) >= 1 AND jsonb_array_length(lifecycle_configuration -> 'rules'::text) <= 1000
    ELSE false
END),
  lifecycle_configuration_generation uuid,
  CONSTRAINT buckets_pkey PRIMARY KEY (id)
);
CREATE TABLE storage.objects (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  bucket_id text,
  name text,
  owner uuid,
  created_at timestamp with time zone DEFAULT now(),
  updated_at timestamp with time zone DEFAULT now(),
  last_accessed_at timestamp with time zone DEFAULT now(),
  metadata jsonb,
  path_tokens ARRAY DEFAULT string_to_array(name, '/'::text),
  version text,
  owner_id text,
  user_metadata jsonb,
  archived_at timestamp with time zone,
  is_delete_marker boolean NOT NULL DEFAULT false,
  is_versioned boolean NOT NULL DEFAULT false,
  CONSTRAINT objects_pkey PRIMARY KEY (id),
  CONSTRAINT objects_bucketId_fkey FOREIGN KEY (bucket_id) REFERENCES storage.buckets(id)
);
CREATE TABLE storage.s3_multipart_uploads (
  id text NOT NULL,
  in_progress_size bigint NOT NULL DEFAULT 0,
  upload_signature text NOT NULL,
  bucket_id text NOT NULL,
  key text NOT NULL,
  version text NOT NULL,
  owner_id text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  user_metadata jsonb,
  metadata jsonb,
  CONSTRAINT s3_multipart_uploads_pkey PRIMARY KEY (id),
  CONSTRAINT s3_multipart_uploads_bucket_id_fkey FOREIGN KEY (bucket_id) REFERENCES storage.buckets(id)
);
CREATE TABLE storage.s3_multipart_uploads_parts (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  upload_id text NOT NULL,
  size bigint NOT NULL DEFAULT 0,
  part_number integer NOT NULL,
  bucket_id text NOT NULL,
  key text NOT NULL,
  etag text NOT NULL,
  owner_id text,
  version text NOT NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT s3_multipart_uploads_parts_pkey PRIMARY KEY (id),
  CONSTRAINT s3_multipart_uploads_parts_upload_id_fkey FOREIGN KEY (upload_id) REFERENCES storage.s3_multipart_uploads(id),
  CONSTRAINT s3_multipart_uploads_parts_bucket_id_fkey FOREIGN KEY (bucket_id) REFERENCES storage.buckets(id)
);
CREATE TABLE storage.buckets_analytics (
  name text NOT NULL,
  type USER-DEFINED NOT NULL DEFAULT 'ANALYTICS'::storage.buckettype,
  format text NOT NULL DEFAULT 'ICEBERG'::text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  deleted_at timestamp with time zone,
  CONSTRAINT buckets_analytics_pkey PRIMARY KEY (id)
);
CREATE TABLE storage.buckets_vectors (
  id text NOT NULL,
  type USER-DEFINED NOT NULL DEFAULT 'VECTOR'::storage.buckettype,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT buckets_vectors_pkey PRIMARY KEY (id)
);
CREATE TABLE storage.vector_indexes (
  id text NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL,
  bucket_id text NOT NULL,
  data_type text NOT NULL,
  dimension integer NOT NULL,
  distance_metric text NOT NULL,
  metadata_configuration jsonb,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT vector_indexes_pkey PRIMARY KEY (id),
  CONSTRAINT vector_indexes_bucket_id_fkey FOREIGN KEY (bucket_id) REFERENCES storage.buckets_vectors(id)
);
CREATE TABLE storage.bucket_lifecycle_states (
  bucket_id text NOT NULL,
  generation uuid,
  next_run_at timestamp with time zone,
  claim_id uuid,
  claim_until timestamp with time zone,
  continuation jsonb CHECK (continuation IS NULL OR jsonb_typeof(continuation) = 'object'::text),
  last_started_at timestamp with time zone,
  last_completed_at timestamp with time zone,
  last_success_at timestamp with time zone,
  last_result jsonb CHECK (last_result IS NULL OR jsonb_typeof(last_result) = 'object'::text),
  failure_count integer NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
  last_error jsonb,
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT bucket_lifecycle_states_pkey PRIMARY KEY (bucket_id),
  CONSTRAINT bucket_lifecycle_states_bucket_id_fkey FOREIGN KEY (bucket_id) REFERENCES storage.buckets(id)
);
CREATE TABLE storage.lifecycle_abandoned_artifacts (
  bucket_id text NOT NULL,
  key text NOT NULL,
  name text NOT NULL,
  version text,
  attempted_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT lifecycle_abandoned_artifacts_pkey PRIMARY KEY (bucket_id, key)
);-- WARNING: This schema is for context only and is not meant to be run.
-- Table order and constraints may not be valid for execution.

CREATE TABLE vault.secrets (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text,
  description text NOT NULL DEFAULT ''::text,
  secret text NOT NULL,
  key_id uuid,
  nonce bytea DEFAULT vault._crypto_aead_det_noncegen(),
  created_at timestamp with time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamp with time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT secrets_pkey PRIMARY KEY (id)
);
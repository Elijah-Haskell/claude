// Tables for the estate-planning suite (the Eternal Pro replacement): a household's people,
// assets, debts, digital assets, fiduciaries and wishes (intake + storage), the vault, data
// acquisition, Kansas document drafting, estate administration after a death or incapacity,
// the adaptive timeline, and sync with Clio and WealthCounsel.
//
// One "household" is one estate-planning client file: a single person or a couple, linked to a
// Lawdesk matter. Everything else hangs off household_id. Money is integer cents. Dates are
// ISO yyyy-mm-dd. Secrets (SSNs, stored passwords) are encrypted with src/estate/crypto.ts and
// only their last four characters are kept in the clear.
//
// Run after the core, documents and auth schemas (it references users, contacts, matters,
// documents and tasks).

const q = (xs: readonly string[]) => xs.map((x) => `'${x}'`).join(",");

export const HOUSEHOLD_STATUSES = ["invited", "in_progress", "submitted", "in_review", "drafting", "signed", "maintenance", "administration", "closed"] as const;
export const PERSON_ROLES = ["client", "spouse", "child", "grandchild", "parent", "sibling", "beneficiary", "fiduciary", "charity", "advisor", "other"] as const;
export const FIDUCIARY_ROLES = [
  "executor",
  "trustee",
  "guardian_minor",
  "conservator_minor",
  "financial_agent",
  "healthcare_agent",
  "digital_executor",
  "pet_caretaker",
] as const;
export const ASSET_CATEGORIES = [
  "bank",
  "investment",
  "retirement",
  "real_estate",
  "business",
  "life_insurance",
  "annuity",
  "vehicle",
  "crypto",
  "intellectual_property",
  "receivable",
  "personal_property",
  "other",
] as const;
/** Who holds title. client1/client2 are the household's first and second client (person ids are stored too). */
export const OWNERSHIP = ["individual", "joint_survivorship", "tenants_in_common", "trust", "business", "pod_tod", "beneficiary_designation", "other"] as const;
export const DEBT_KINDS = ["mortgage", "heloc", "auto_loan", "credit_card", "student_loan", "personal_loan", "medical", "tax", "business", "other"] as const;
export const DIGITAL_CATEGORIES = [
  "email",
  "social_media",
  "cloud_storage",
  "photos",
  "financial",
  "crypto_wallet",
  "shopping",
  "subscriptions",
  "domains_websites",
  "gaming",
  "loyalty_rewards",
  "devices",
  "password_manager",
  "business_accounts",
  "health",
  "other",
] as const;
export const DIGITAL_INSTRUCTIONS = ["close", "memorialize", "transfer", "archive_then_close", "keep_active", "fiduciary_decides"] as const;
export const LIFE_EVENTS = [
  // About a person in the household.
  "death",
  "incapacity",
  "capacity_restored",
  "marriage",
  "divorce",
  "birth_or_adoption",
  "moved_state",
  "asset_change",
  // Administration steps (the court and the fiduciary).
  "petition_filed",
  "order_fixing_hearing",
  "first_publication",
  "last_publication",
  "hearing_held",
  "letters_issued",
  "pr_qualified",
  "spousal_notice_sent",
  "inventory_filed",
  "creditor_actual_notice",
  "trusteeship_accepted",
  "trustee_knows_irrevocable",
  "trust_contest_notice_sent",
  "guardian_appointed",
  "conservator_appointed",
  "emergency_guardian_appointed",
  "plan_filed",
  "court_order_on_assets",
  "final_settlement_petition",
  "estate_closed",
  "other",
] as const;
export const ADMIN_PATHS = [
  "undecided",
  "non_probate_only", // everything passes outside probate (joint, POD/TOD, beneficiary designations, trust)
  "small_estate_affidavit", // K.S.A. 59-1507b
  "refusal_of_letters", // K.S.A. 59-2287
  "determination_of_descent", // K.S.A. 59-2250
  "simplified", // Kansas Simplified Estates Act, K.S.A. 59-3201 et seq.
  "supervised", // full administration
  "trust_administration",
  "guardianship_conservatorship",
] as const;
export const LEDGER_KINDS = ["receipt", "disbursement", "claim", "distribution", "valuation"] as const;
export const CLAIM_STATUSES = ["filed", "allowed", "disallowed", "paid", "withdrawn"] as const;
export const DRAFT_TYPES = [
  "will",
  "pour_over_will",
  "revocable_trust",
  "financial_poa",
  "healthcare_poa",
  "living_will",
  "tod_deed",
  "small_estate_affidavit",
  "digital_assets_authorization",
  "funding_letter",
  "execution_instructions",
] as const;
export const DRAFT_STATUSES = ["draft", "attorney_approved", "sent_for_signing", "signed", "superseded"] as const;
export const TIMELINE_STATUSES = ["open", "done", "not_applicable", "waived"] as const;
export const SYNC_SYSTEMS = ["clio", "wealthcounsel"] as const;
export const ACQUISITION_SOURCES = ["csv", "document_extraction", "plaid", "county_records", "password_manager", "clio", "manual"] as const;

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS estate_households (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,                       -- "Robert and Linda Hayes"
  matter_id INTEGER REFERENCES matters(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'invited' CHECK (status IN (${q(HOUSEHOLD_STATUSES)})),
  questionnaire_id INTEGER,                 -- estate_questionnaires(id); null = the built-in Kansas questionnaire
  portal_token TEXT UNIQUE,                 -- the client's invite link key
  portal_token_expires TEXT,
  review_frequency TEXT NOT NULL DEFAULT 'annual' CHECK (review_frequency IN ('off','quarterly','semiannual','annual')),
  next_review_on TEXT,
  submitted_at TEXT,
  owner_id INTEGER REFERENCES users(id),    -- responsible attorney
  state TEXT NOT NULL DEFAULT 'KS',
  county TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS estate_people (
  id INTEGER PRIMARY KEY,
  household_id INTEGER NOT NULL REFERENCES estate_households(id) ON DELETE CASCADE,
  contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
  role TEXT NOT NULL CHECK (role IN (${q(PERSON_ROLES)})),
  position INTEGER NOT NULL DEFAULT 0,      -- client 1 = 0, client 2 = 1, then the rest
  first_name TEXT NOT NULL DEFAULT '',
  middle_name TEXT,
  last_name TEXT NOT NULL DEFAULT '',
  suffix TEXT,
  preferred_name TEXT,
  organization TEXT,                        -- for charities, trust companies, advisors
  relationship TEXT,                        -- to client 1, in words ("son", "Linda's daughter from first marriage")
  related_to TEXT NOT NULL DEFAULT 'both' CHECK (related_to IN ('client1','client2','both','none')),
  dob TEXT,
  email TEXT,
  phone TEXT,
  address TEXT NOT NULL DEFAULT '{}',       -- JSON {line1,line2,city,state,zip,county}
  ssn_enc TEXT,
  ssn_last4 TEXT,
  citizenship TEXT,
  marital_status TEXT,                      -- clients: single, married, divorced, widowed, separated
  marriage_date TEXT,                       -- clients: for the elective share (K.S.A. 59-6a202)
  prior_marriages TEXT,
  has_prenup INTEGER NOT NULL DEFAULT 0,
  special_needs INTEGER NOT NULL DEFAULT 0,
  occupation TEXT,
  employer TEXT,
  veteran INTEGER NOT NULL DEFAULT 0,
  deceased_on TEXT,
  incapacitated_on TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS estate_people_household ON estate_people(household_id, position);

-- Who serves in which role for whose plan, in order (rank 1 = first choice, 2 = first alternate, ...).
CREATE TABLE IF NOT EXISTS estate_fiduciaries (
  id INTEGER PRIMARY KEY,
  household_id INTEGER NOT NULL REFERENCES estate_households(id) ON DELETE CASCADE,
  for_person_id INTEGER NOT NULL REFERENCES estate_people(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN (${q(FIDUCIARY_ROLES)})),
  person_id INTEGER NOT NULL REFERENCES estate_people(id) ON DELETE CASCADE,
  rank INTEGER NOT NULL DEFAULT 1,
  serves_jointly INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  UNIQUE (for_person_id, role, person_id)
);

-- Who gets what, per client's plan. share_pct for residuary shares; asset_id or description for specific gifts.
CREATE TABLE IF NOT EXISTS estate_gifts (
  id INTEGER PRIMARY KEY,
  household_id INTEGER NOT NULL REFERENCES estate_households(id) ON DELETE CASCADE,
  for_person_id INTEGER NOT NULL REFERENCES estate_people(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('specific','cash','residuary','contingent_residuary')),
  beneficiary_person_id INTEGER REFERENCES estate_people(id) ON DELETE CASCADE,
  asset_id INTEGER,
  description TEXT,
  amount_cents INTEGER,
  share_pct REAL,
  per_stirpes INTEGER NOT NULL DEFAULT 1,
  conditions TEXT,                          -- "at age 25", "in trust until 30"
  position INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS estate_assets (
  id INTEGER PRIMARY KEY,
  household_id INTEGER NOT NULL REFERENCES estate_households(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK (category IN (${q(ASSET_CATEGORIES)})),
  description TEXT NOT NULL,
  institution TEXT,
  account_last4 TEXT,
  account_enc TEXT,                         -- full account number, encrypted (optional)
  owner_person_id INTEGER REFERENCES estate_people(id) ON DELETE SET NULL,
  joint_owner_person_id INTEGER REFERENCES estate_people(id) ON DELETE SET NULL,
  ownership TEXT NOT NULL DEFAULT 'individual' CHECK (ownership IN (${q(OWNERSHIP)})),
  title_notes TEXT,
  value_cents INTEGER,
  value_as_of TEXT,
  cost_basis_cents INTEGER,
  -- Beneficiary designations / POD / TOD: JSON [{personId|name, kind:'primary'|'contingent', pct}]
  designations TEXT NOT NULL DEFAULT '[]',
  -- Real estate
  address TEXT NOT NULL DEFAULT '{}',
  legal_description TEXT,
  parcel_id TEXT,
  county TEXT,
  is_homestead INTEGER NOT NULL DEFAULT 0,
  -- Insurance / annuity / retirement
  policy_type TEXT,
  face_amount_cents INTEGER,
  insured_person_id INTEGER REFERENCES estate_people(id) ON DELETE SET NULL,
  -- Administration (after a death): date-of-death value and what happened to it.
  dod_value_cents INTEGER,
  dod_value_source TEXT,
  admin_status TEXT NOT NULL DEFAULT 'held' CHECK (admin_status IN ('held','located','collected','retitled','sold','distributed','abandoned')),
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN (${q(ACQUISITION_SOURCES)}, 'client')),
  source_ref TEXT,                          -- acquisition id / Plaid account id / document id
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS estate_assets_household ON estate_assets(household_id);

CREATE TABLE IF NOT EXISTS estate_debts (
  id INTEGER PRIMARY KEY,
  household_id INTEGER NOT NULL REFERENCES estate_households(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN (${q(DEBT_KINDS)})),
  creditor TEXT NOT NULL,
  account_last4 TEXT,
  owner_person_id INTEGER REFERENCES estate_people(id) ON DELETE SET NULL,
  joint INTEGER NOT NULL DEFAULT 0,
  balance_cents INTEGER,
  balance_as_of TEXT,
  secured_by_asset_id INTEGER REFERENCES estate_assets(id) ON DELETE SET NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

-- RUFADAA (K.S.A. 58-4801 et seq.): per-account instructions and whether the fiduciary may see content.
CREATE TABLE IF NOT EXISTS estate_digital_assets (
  id INTEGER PRIMARY KEY,
  household_id INTEGER NOT NULL REFERENCES estate_households(id) ON DELETE CASCADE,
  owner_person_id INTEGER REFERENCES estate_people(id) ON DELETE SET NULL,
  category TEXT NOT NULL CHECK (category IN (${q(DIGITAL_CATEGORIES)})),
  service TEXT NOT NULL,
  url TEXT,
  username TEXT,
  secret_enc TEXT,                          -- optional stored password / recovery phrase, encrypted
  instruction TEXT NOT NULL DEFAULT 'fiduciary_decides' CHECK (instruction IN (${q(DIGITAL_INSTRUCTIONS)})),
  allow_content_disclosure INTEGER NOT NULL DEFAULT 0,  -- RUFADAA: may the fiduciary see the content of communications
  online_tool_used INTEGER NOT NULL DEFAULT 0,          -- e.g. Google Inactive Account Manager, Facebook legacy contact
  recipient_person_id INTEGER REFERENCES estate_people(id) ON DELETE SET NULL,
  notes TEXT,
  source TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

-- Free-form questionnaire answers (anything that isn't a person, asset, debt, digital asset, fiduciary or gift).
CREATE TABLE IF NOT EXISTS estate_answers (
  household_id INTEGER NOT NULL REFERENCES estate_households(id) ON DELETE CASCADE,
  person_id INTEGER REFERENCES estate_people(id) ON DELETE CASCADE,  -- null = household-wide
  key TEXT NOT NULL,                        -- question key, e.g. "funeral.disposition"
  value TEXT NOT NULL,                      -- JSON
  updated_by INTEGER REFERENCES users(id),
  updated_by_client INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (household_id, key, person_id)
);

-- Firm-built questionnaires. sections is JSON (see src/estate/questionnaire.ts for the shape).
CREATE TABLE IF NOT EXISTS estate_questionnaires (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  sections TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

-- The vault: a household's important papers, where the originals are, and who may get them when.
CREATE TABLE IF NOT EXISTS estate_vault_items (
  id INTEGER PRIMARY KEY,
  household_id INTEGER NOT NULL REFERENCES estate_households(id) ON DELETE CASCADE,
  owner_person_id INTEGER REFERENCES estate_people(id) ON DELETE SET NULL,
  document_id INTEGER REFERENCES doc_documents(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,                       -- will, trust, poa, deed, policy, statement, id, other ...
  title TEXT NOT NULL,
  original_location TEXT,                   -- "Firm vault, drawer 3", "Client's safe deposit box, Emprise Bank"
  release_on TEXT NOT NULL DEFAULT 'never' CHECK (release_on IN ('never','now','incapacity','death')),
  release_to TEXT NOT NULL DEFAULT '[]',    -- JSON [person id]
  uploaded_by_client INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

-- Every look at or release of vault contents and secrets.
CREATE TABLE IF NOT EXISTS estate_access_log (
  id INTEGER PRIMARY KEY,
  household_id INTEGER NOT NULL REFERENCES estate_households(id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id),
  via_portal INTEGER NOT NULL DEFAULT 0,
  action TEXT NOT NULL,                     -- view_ssn, view_secret, download, release, export ...
  target TEXT NOT NULL,                     -- "person:12", "vault:4", "digital:9"
  ip TEXT
);

-- Data acquisition: an import or extraction run, proposing records the firm accepts or rejects.
CREATE TABLE IF NOT EXISTS estate_acquisitions (
  id INTEGER PRIMARY KEY,
  household_id INTEGER NOT NULL REFERENCES estate_households(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN (${q(ACQUISITION_SOURCES)})),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','review','accepted','rejected','failed')),
  document_id INTEGER REFERENCES doc_documents(id) ON DELETE SET NULL,
  label TEXT,
  proposals TEXT NOT NULL DEFAULT '[]',     -- JSON [{kind:'asset'|'debt'|'person'|'digital', data:{...}, confidence, evidence, decision}]
  error TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Life and administration events. The adaptive timeline is computed from these.
CREATE TABLE IF NOT EXISTS estate_events (
  id INTEGER PRIMARY KEY,
  household_id INTEGER NOT NULL REFERENCES estate_households(id) ON DELETE CASCADE,
  person_id INTEGER REFERENCES estate_people(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN (${q(LIFE_EVENTS)})),
  on_date TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '{}',       -- JSON, e.g. {creditor:"..."} or {county:"Sedgwick", caseNumber:"..."}
  recorded_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS estate_events_household ON estate_events(household_id, on_date);

-- One administration per decedent (or incapacitated person).
CREATE TABLE IF NOT EXISTS estate_administrations (
  id INTEGER PRIMARY KEY,
  household_id INTEGER NOT NULL REFERENCES estate_households(id) ON DELETE CASCADE,
  subject_person_id INTEGER NOT NULL REFERENCES estate_people(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('death','incapacity')),
  path TEXT NOT NULL DEFAULT 'undecided' CHECK (path IN (${q(ADMIN_PATHS)})),
  fiduciary_person_id INTEGER REFERENCES estate_people(id) ON DELETE SET NULL,
  court_county TEXT,
  case_number TEXT,
  has_will INTEGER,
  will_vault_item_id INTEGER REFERENCES estate_vault_items(id) ON DELETE SET NULL,
  estate_tax_return_required INTEGER,       -- null = not assessed
  matter_id INTEGER REFERENCES matters(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  opened_on TEXT NOT NULL,
  closed_on TEXT,
  notes TEXT,
  UNIQUE (subject_person_id, kind)
);

-- The administration's books: receipts, disbursements, creditor claims, distributions.
CREATE TABLE IF NOT EXISTS estate_ledger (
  id INTEGER PRIMARY KEY,
  administration_id INTEGER NOT NULL REFERENCES estate_administrations(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN (${q(LEDGER_KINDS)})),
  on_date TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  asset_id INTEGER REFERENCES estate_assets(id) ON DELETE SET NULL,
  party TEXT,                               -- payer / payee / creditor / beneficiary name
  party_person_id INTEGER REFERENCES estate_people(id) ON DELETE SET NULL,
  claim_status TEXT CHECK (claim_status IS NULL OR claim_status IN (${q(CLAIM_STATUSES)})),
  memo TEXT,
  document_id INTEGER REFERENCES doc_documents(id) ON DELETE SET NULL,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  deleted_at TEXT
);

-- The adaptive timeline, materialised: one row per rule that applies. Recomputed whenever an event,
-- the administration path or the household changes; status and completion survive recomputation.
CREATE TABLE IF NOT EXISTS estate_timeline (
  id INTEGER PRIMARY KEY,
  household_id INTEGER NOT NULL REFERENCES estate_households(id) ON DELETE CASCADE,
  administration_id INTEGER REFERENCES estate_administrations(id) ON DELETE CASCADE,
  rule_id TEXT NOT NULL,
  instance TEXT NOT NULL DEFAULT '',        -- distinguishes repeats (e.g. one per creditor notice)
  title TEXT NOT NULL,
  who TEXT,
  earliest_on TEXT,                         -- may not happen before
  due_on TEXT,                              -- must happen by
  basis TEXT,                               -- "Date of death 2026-11-02 + 6 months"
  citation TEXT,
  url TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN (${q(TIMELINE_STATUSES)})),
  done_on TEXT,
  task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  stale INTEGER NOT NULL DEFAULT 0,         -- the rule no longer applies after a change; kept for history
  updated_at TEXT NOT NULL,
  UNIQUE (household_id, administration_id, rule_id, instance)
);

-- Kansas documents generated from the household data. The lawyer must approve before anything goes out.
CREATE TABLE IF NOT EXISTS estate_drafts (
  id INTEGER PRIMARY KEY,
  household_id INTEGER NOT NULL REFERENCES estate_households(id) ON DELETE CASCADE,
  for_person_id INTEGER REFERENCES estate_people(id) ON DELETE SET NULL,
  doc_type TEXT NOT NULL CHECK (doc_type IN (${q(DRAFT_TYPES)})),
  template_version TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN (${q(DRAFT_STATUSES)})),
  body TEXT NOT NULL,                       -- the generated document (HTML)
  warnings TEXT NOT NULL DEFAULT '[]',      -- JSON [string]: missing facts, statutory issues
  execution TEXT NOT NULL DEFAULT '{}',     -- JSON: witnesses/notary requirements and checklist state
  document_id INTEGER REFERENCES doc_documents(id) ON DELETE SET NULL,
  approved_by INTEGER REFERENCES users(id),
  approved_at TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Links between our records and Clio / WealthCounsel records, for two-way sync.
CREATE TABLE IF NOT EXISTS estate_sync_links (
  id INTEGER PRIMARY KEY,
  system TEXT NOT NULL CHECK (system IN (${q(SYNC_SYSTEMS)})),
  entity TEXT NOT NULL,                     -- household, person, asset, timeline, document ...
  local_id INTEGER NOT NULL,
  remote_type TEXT NOT NULL,                -- contact, matter, relationship, task, calendar_entry, document, note
  remote_id TEXT NOT NULL,
  remote_etag TEXT,
  local_hash TEXT,                          -- hash of what we last sent, to spot local changes
  remote_updated_at TEXT,
  synced_at TEXT NOT NULL,
  UNIQUE (system, entity, local_id, remote_type)
);

CREATE TABLE IF NOT EXISTS estate_sync_log (
  id INTEGER PRIMARY KEY,
  system TEXT NOT NULL,
  household_id INTEGER REFERENCES estate_households(id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('push','pull','webhook')),
  ok INTEGER NOT NULL,
  summary TEXT NOT NULL,
  detail TEXT
);

CREATE TABLE IF NOT EXISTS estate_sync_settings (
  system TEXT PRIMARY KEY CHECK (system IN (${q(SYNC_SYSTEMS)})),
  enabled INTEGER NOT NULL DEFAULT 0,
  auto_push_on_submit INTEGER NOT NULL DEFAULT 1,
  config TEXT NOT NULL DEFAULT '{}',        -- JSON; tokens encrypted inside
  updated_at TEXT NOT NULL
);

-- ---------------------------------------------------------------- area tables
-- Each area adds its own extra tables only inside its own section below.

-- [questionnaire]
-- Client portal requests by address (hashed), for rate limits: 'bad' = wrong or expired link, 'write' = a save.
CREATE TABLE IF NOT EXISTS estate_portal_hits (
  ip_hash TEXT NOT NULL,
  at INTEGER NOT NULL,                      -- epoch milliseconds
  outcome TEXT NOT NULL CHECK (outcome IN ('bad','write','limited'))
);
CREATE INDEX IF NOT EXISTS estate_portal_hits_ip ON estate_portal_hits(ip_hash, at);

-- [acquisition]
-- Firm-wide settings for the vault and data acquisition (AI extraction switch, storage limit).
CREATE TABLE IF NOT EXISTS estate_acq_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,                      -- JSON
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL
);

-- Bank links made through Plaid. The access token is encrypted (crypto.ts); never sent to the browser.
CREATE TABLE IF NOT EXISTS estate_plaid_items (
  id INTEGER PRIMARY KEY,
  household_id INTEGER NOT NULL REFERENCES estate_households(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  access_token_enc TEXT NOT NULL,
  institution TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  last_pulled_at TEXT,
  removed_at TEXT,
  UNIQUE (household_id, item_id)
);

-- Emergency cards: the QR code on a printed card opens /api/estate/emergency/<token>.
CREATE TABLE IF NOT EXISTS estate_emergency_cards (
  id INTEGER PRIMARY KEY,
  household_id INTEGER NOT NULL REFERENCES estate_households(id) ON DELETE CASCADE,
  person_id INTEGER NOT NULL REFERENCES estate_people(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  medical_notes TEXT,                       -- allergies, conditions: printed only if the client agrees
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  revoked_at TEXT
);

-- [drafting]
-- Extra facts about each estate_drafts row: the resolved document (blocks JSON, so the HTML and the
-- Word file always match), the hash of the client data it was built from (stale detection), the
-- options chosen, and the real-estate asset for a transfer-on-death deed.
CREATE TABLE IF NOT EXISTS estate_draft_meta (
  draft_id INTEGER PRIMARY KEY REFERENCES estate_drafts(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  asset_id INTEGER REFERENCES estate_assets(id) ON DELETE SET NULL,
  options TEXT NOT NULL DEFAULT '{}',
  data_hash TEXT NOT NULL,
  blocks TEXT NOT NULL DEFAULT '[]',
  placeholders INTEGER NOT NULL DEFAULT 0,
  sources TEXT NOT NULL DEFAULT '[]'
);
-- Who did what to a draft, and when (generated, regenerated, approved, saved, status changes).
CREATE TABLE IF NOT EXISTS estate_draft_events (
  id INTEGER PRIMARY KEY,
  draft_id INTEGER NOT NULL REFERENCES estate_drafts(id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id),
  action TEXT NOT NULL,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS estate_draft_events_draft ON estate_draft_events(draft_id, id);

-- [administration]
-- Per-administration overrides of facts the timeline otherwise works out from the file
-- (surviving spouse, trust, springing POA, the estate's first tax year end ...). JSON object.
CREATE TABLE IF NOT EXISTS estate_admin_facts (
  administration_id INTEGER PRIMARY KEY REFERENCES estate_administrations(id) ON DELETE CASCADE,
  facts TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);
-- More about a timeline row: the note given when it was marked done / not applicable / waived, who
-- did it, whether it was marked done automatically by a recorded event, its calendar entry, and the
-- last computed details (so a row that no longer applies can still be shown as it was).
CREATE TABLE IF NOT EXISTS estate_timeline_meta (
  timeline_id INTEGER PRIMARY KEY REFERENCES estate_timeline(id) ON DELETE CASCADE,
  note TEXT,
  status_by INTEGER REFERENCES users(id),
  status_at TEXT,
  auto_done INTEGER NOT NULL DEFAULT 0,
  cal_event_id INTEGER,                     -- cal_events(id), when added to the calendar
  details TEXT NOT NULL DEFAULT '{}'
);

-- [sync]
-- A field where both Lawdesk and Clio/WealthCounsel changed since the last sync, waiting for a person
-- to choose (status open), or a change applied automatically and kept for the audit trail.
CREATE TABLE IF NOT EXISTS estate_sync_conflicts (
  id INTEGER PRIMARY KEY,
  household_id INTEGER NOT NULL REFERENCES estate_households(id) ON DELETE CASCADE,
  system TEXT NOT NULL,
  entity TEXT NOT NULL,                     -- person
  local_id INTEGER NOT NULL,
  remote_id TEXT NOT NULL,
  field TEXT NOT NULL,                      -- firstName, email, phone, address, dob ...
  ours TEXT,                                -- JSON
  theirs TEXT,                              -- JSON
  ours_at TEXT,
  theirs_at TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','kept_ours','took_theirs')),
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  resolved_by INTEGER REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS estate_sync_conflicts_household ON estate_sync_conflicts(household_id, status);

-- The values both sides agreed on at the last sync, per link (JSON), for three-way comparison.
CREATE TABLE IF NOT EXISTS estate_sync_base (
  link_id INTEGER PRIMARY KEY REFERENCES estate_sync_links(id) ON DELETE CASCADE,
  vals TEXT NOT NULL DEFAULT '{}'
);

-- Clio webhook subscriptions. The URL carries a random token; the hook secret Clio sends in the
-- handshake is stored encrypted (ESTATE_DATA_KEY) and used to check X-Hook-Signature.
CREATE TABLE IF NOT EXISTS estate_sync_webhooks (
  id INTEGER PRIMARY KEY,
  system TEXT NOT NULL DEFAULT 'clio',
  model TEXT NOT NULL,                      -- contact, matter, task
  url_token TEXT NOT NULL UNIQUE,
  remote_id TEXT,
  secret_enc TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','failed','deleted')),
  expires_at TEXT,
  created_at TEXT NOT NULL,
  renewed_at TEXT,
  last_event_at TEXT,
  last_error TEXT
);
`;

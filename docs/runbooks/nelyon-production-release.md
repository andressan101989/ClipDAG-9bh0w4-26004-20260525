# Nelyon controlled production release runbook

This runbook operates the single production authority implemented by
`.github/workflows/nelyon-production-release.yml`. It does not grant release
authority by itself. The policy file, GitHub Environment, exact workflow run,
persistent owner declaration, dispatch authorization, and postchecks must all
agree.

## Five steps for a production change

1. **Verify code and scope.** Bind the release to protected main and inspect the
   manifest, including transitive dependencies. Determine risk from the
   operations and reachable resources.
2. **Run applicable checks.** Frontend-only changes need their build, focused
   tests and smoke check. Backend and integration changes also need compatibility,
   security and service recovery checks. Database, permission and financial
   changes need the exact catalog, integrity and reconciliation checks that
   apply to their impact. B2 is critical because it changes SQL, permissions and
   creates an active scheduler.
3. **Confirm recovery.** Use the existing current provider backup when data
   recovery requires one, plus the approved source for affected services. A
   frontend-only release with no data effect needs no database backup. B2 needs
   a recent completed physical backup and a verified immutable journal.
4. **Integrate and deploy.** Use the existing protected path. V2 registers a
   single authenticated owner approval for the final material scope. Its
   checkpoints handle technical renewal and resume without another owner review.
   Record only verified provider effects and reconcile uncertain ones before retry.
5. **Verify production and close.** Check the affected resources, the natural
   scheduler tick and worker response when applicable, and the financial
   attribution required by the manifest. Verify postcheck and baseline before
   closing consent.

The protected workflow keeps separate machine checkpoints for restart safety.
A content-addressed publication already verified by the configured R2 publisher
does not need another immediate download. Resume still reads the persisted bytes.
The journal only supports immutable revisions. The live retention check protects
persistent consent, revocations
and checkpoints from loss or replay. The approval remains valid through technical
evidence renewal while the material scope stays unchanged.

## Dormant Creator Premium F3 foundation

`finance_authority_transition` authorizes only the exact foundation delta from
baseline `238e987933c7198400534121e61fb3d2750ba5ba`. The immutable reviewed source
`aea1a8772ea0ca9c0ede94a9b1f103eaa200dccc` is an audit reference for the exact
productive blobs, rather than a required ancestor or available Git object after
GitHub Rebase and merge. The final approved release SHA must preserve the verified
chain `238e987933c7198400534121e61fb3d2750ba5ba` → stable pre-F3 protected-main
integration base `2d8bf717a011f3afe54af1df5cd0f991f94811f3` → approved SHA.
It is supplied by the request, must equal fetched protected `main`, and is bound
into the manifest/artifact with the protected policy digest and compiler/adapter
bytes. There is no self-referential future commit pin. Rewritten commit identities
are accepted only when the exact reviewed migration, Edge, config, finance
parser and client blobs and the entire productive diff from the verified
baseline match the protected policy.

The entire productive closure is one new migration,
`20261025011000_creator_premium_f3_bounded_financial_activation.sql` (Git blob
`8d3e57ccf78de470c951fa4f43d2aeb6fd2233da`, SHA-256
`b72c9d74368b4bcf54d120d76273154367922aaa4ff1876f828715b7cda54dc6`), and the
changed existing `bdag-ledger` source (Git blob
`d13817091912dc1d9f80d143f95b8676ce26162a`, bundle SHA-256
`79e79bd31a62920401b8d55d48e1754ce58149294c8960c7995a070078b796f9`).
The committed config blob is unchanged; config is not a productive resource in
this release. Additional migrations, functions, shared files or config changes,
missing/extra attestations, wrong ancestors, altered bytes and transition reuse
after baseline promotion fail closed. `bdag-ledger` is already managed; no
second function is enrolled. Risk remains HIGH.

This reviewed source records that the frozen F2 parser at integration base
`2d8bf717a011f3afe54af1df5cd0f991f94811f3` cannot represent a truthful active
subscription. Its exact parser blob is
`40e7fd7809ca61570b9c8c00d438f5e83021be45` (SHA-256
`e55a1c494a8055af1f0990bc096e043aa3c70de693fa85945c161bc6a61fdcc2`).
F3 therefore requires the exact `creator-premium-f3-v2` client contract before
purchase or subscription can reach the canonical RPC. The reviewed parser blob
is `591a7d91de580c473af8812954ab806e1d4e01c7` (SHA-256
`422d20fdfde1d525d6fd34585257355f129cca9ac3a88ad6f351d2d8a2c38f7a`) and the
reviewed ledger client blob is `7c169e05d5d23bcb5e3834abfd559cd098602db1`
(SHA-256 `bb3978856789dae33677592b4cd5c0b7f60030b9113cb3bc32032f1501f0f328`).
Earlier migration, Edge, parser or client bytes fail closed. This is an upgrade
boundary, not installed-F2 compatibility and not permission to activate Finance.

The separate versioned `finance_authority` evidence attests relation columns,
constraints and validation, RESTRICT FKs, indexes and validity, enabled trigger
definitions, RLS/FORCE RLS, owners and ACLs, and the canonical function call
closure. FK enforcement evidence includes both referencing and referenced
triggers, even on targets outside the selected finance tables. Stable constraint,
relation, event and function identities bind the exact enabled/deferral state;
generated RI trigger names and OIDs are excluded. Private finance FK evidence
is recorded with the selected private relation, avoiding duplicate entries in
legacy public-ledger comparisons. The canonical function call
closure includes every overload, definition, owner, path and ACL. The two
foundation guards must remain exactly installed:
`creator_premium_finance_policy_f3_foundation_off_check` and
`creator_premium_finance_auth_f3_foundation_insert_guard`. Both v1 read
projections have exact predecessor/successor attestations; the two v2 reads and
separate Admin read are authenticated-only. Purchase has exactly four UUID
arguments plus the client-contract text, while subscribe has three UUID
arguments plus the same text. Purchase/subscribe/refunds remain service-only,
their predecessor overloads are absent, and private helpers remain owner-only.
The existing authenticated RPC verifier remains strict.

The adapter selects legacy/F3 fact SQL from the validated migration inventory
before SQL parsing, so the legacy query never references the absent
authorization table. Legacy policy normalization uses `to_jsonb`; installed F3
must contain both activation fields. Query bytes, selection, schema/catalog
phase and snapshot identity are attested. Mutable rows do not enter the static
authority baseline, and the historical owner-reviewed baseline digest is not
reinterpreted. Existing ledger/Admin dependency authority is observed freshly
and must remain byte-for-byte identical across the release; a local fixture's
legacy grants are never an allowlist.

PostgreSQL deparsers such as `pg_get_constraintdef` consult the session
`search_path`. The static finance-authority query therefore pins its own
transaction-local path to `pg_catalog, public, extensions` before catalog
deparsing. This prevents an otherwise identical foreign key from being rendered
as either `REFERENCES users(id)` or `REFERENCES auth.users(id)` solely because a
Management API or disposable test role inherited a different path. The pinned
query is exercised under both ambient paths and must produce identical evidence.

`finance_facts` retains one-way identity hashes, full-row binding digests, exact
decimal strings, targets/accounts/fees/transaction bindings, status/timestamps,
historical gross acquisition exposure and actual binding reconciliation.
Exposure includes refunded, reversed, expired and cancelled history. This
foundation accepts only empty authorization/receipt/period/subscription/Premium
transaction inventories, clean reconciliation and zero release movement, with
Finance false/false/false/0, `activation_mode=off` and null active authorization.
Generic ledger growth remains subject to the existing full finance classifier;
no release-attributed movement is accepted.

Security Advisor permits only the exact phase-approved projection changes and
new owner-only private authorization relation. Every unrelated finding,
exception, relation and cron identity is preserved. P3 and MEDIA-C1 controls are
unchanged. Local clone evidence verifies the catalog contract but is not a
production observation or release authorization. Real pre/post snapshots remain
mandatory, including backup, concurrency, SHA, manifest and policy controls.

Public mode, canary arming, activation and disarm are not accepted by this
foundation policy. A later exact owner-approved activation requires a separate
protected policy/migration replacing both guards. After dormant release, promote
the baseline separately through the protected process and obtain a fresh
`NO PRODUCTIVE CHANGES` plan. No workflow dispatch, protected-variable update,
participant selection or BDAG movement is authorized by these instructions.

G1 remains the persistent owner declaration
`SUPABASE_GITHUB_AUTO_DEPLOY_EXPECTED=OFF`, with observed state `UNAVAILABLE`
and `independently_verified=false`. No screenshot freshness or automatic
observation claim is restored.

Local governance verification:

```powershell
$env:RUN_F3_GOVERNANCE_LOCAL='1'
node --test tests/nelyonProductionReleaseGate.test.mjs tests/nelyonProductionSnapshotAdapter.test.mjs
```

The opt-in local catalog test creates an isolated database from the stable
`algo6_final_compile_a2` base and replays the complete 21-migration Creator
Premium chain from B1 through F2. Every migration is loaded from its exact Git
blob with LF line endings rather than from the Windows checkout or a mutable
phase fixture. It then applies the unchanged F3 migration and tests rolled-back
SQL security mutations. The replay is expected to reproduce the live pre-F3
catalog exactly, including the F1 financial-history helper still used by draft
deletion. The test drops only its generated `premium_f3_governance_<pid>_<time>`
database in `finally`.

## Single-owner security model

The only authorized human account is `andressan101989`. A scoped owner prompt
authorizes one defined operation; Codex dispatches the canonical workflow with
the exact SHA, unique release ID, mode, and policy confirmation class. The
Environment uses automatic authorization, so there is no deployment approval comment
and the owner's identity is never reused to simulate a review.

Compensating controls bind the run and attempt to the protected `main` branch,
immutable manifest, policy digest, project, current empty deployment approval
history, the fail-closed auto-deploy expectation, snapshots, backup, and
postchecks. Re-running a workflow creates a new attempt and repeats every
technical gate.

## GitHub production configuration

Configure repository **Settings → Environments → production** as follows:

- Environment ID: `23906772073`
- Required reviewer: `None`
- Authorization mode: `automatic`
- Deployment branches and tags: `Selected branches and tags`
- Selected branch: `main`
- Allow administrators to bypass configured protection rules: `OFF`

Confirm the API returns the exact Environment ID, no human or timed protection
rules, one branch policy named `main`, and no administrative bypass. The
workflow also requires current empty deployment approval history and rejects
any other snapshot.

Create one Environment secret by name only:

- `SUPABASE_ACCESS_TOKEN`

This is the scoped project deployment token. The fixed snapshot adapter uses
the same identity only through an immutable allowlist of Management API GET
endpoints and `/database/query/read-only`; it does not claim that the identity
itself is read-only. Migration dry-run and apply use the pinned official CLI,
which provisions its temporary `cli_login_postgres` role through Supabase's
control plane. The workflow does not store or require the PostgreSQL password.

Never copy a value into this runbook, the policy, a manifest, an artifact, a
workflow input, or a log. Do not add `service_role`; this gate does not require
it. The `plan` job and `gate_proof` path do not reference deployment secrets.

Set the independently reviewed policy digest in the Environment variable
`NELYON_RELEASE_POLICY_SHA256`. It must be the SHA-256 of the exact reviewed
policy bytes committed to `main`, not a reformatted JSON equivalent.

Create one protected Environment variable:

- `SUPABASE_GITHUB_AUTO_DEPLOY_EXPECTED=OFF`

This is an `OWNER_PERSISTENT_DECLARATION` of the required configuration. It is
not a live provider observation. The gate records `observed_state=UNAVAILABLE`
and `independently_verified=false`; in plain language, the toggle is **not independently verified** because Supabase does not currently document a
reliable API or CLI field for reading **Deploy to production**. Missing, empty,
`ON`, `UNKNOWN`, lowercase, padded, or any other value fails closed. Never
describe this declaration as proof that the current provider setting is OFF.

Protect `main` with required pull requests, branch integrity controls, no
force pushes, and no unnecessary administrative bypass. With one owner, use
zero required code approvals so the repository remains operable. Production
still requires the Environment boundary and every automated technical gate.

## Baseline candidate to verified

The current expanded 19-function baseline is `verified`. A later managed-scope
change returns it to `candidate`; equality with GitHub `main` is not enough.
Capture a complete read-only owner-control-plane snapshot covering:

1. exact remote migration inventory, count, and latest version;
2. managed and unmanaged remote function inventories;
3. function versions, `verify_jwt`, and demonstrable source parity;
4. `supabase/config.toml` parity for every managed function;
5. cron and security inventory;
6. project health;
7. Premium Finance switches and fee; and
8. Premium transaction count and C2-attributed BDAG movement.

Run the pure baseline verifier outside GitHub Actions. It must return separate
digests for migrations, managed functions, unmanaged functions, function
source parity, config/`verify_jwt`, cron/security, and finance. Any incomplete,
ambiguous, or paginated evidence keeps the affected resource blocked.

The owner then reviews the proposal, commits the proposed policy change in a
separate protected Git commit, and updates `NELYON_RELEASE_POLICY_SHA256` to
the exact committed policy bytes. The workflow has `contents: read` and cannot
promote its own baseline. After a future successful release, record the prior
release ID, manifest SHA-256, and postcheck evidence SHA-256 before advancing
the baseline through the same external procedure.

### Release V2 owner baseline promotion and recovery

1. Run `release_v2_baseline` on the approved source and capture the completed
   preview run ID and policy proposal. The protected workflow has read-only
   GitHub permissions.
2. Open a policy-only PR with the separate release dispatcher. Its signed head
   must have the approved source as its only parent. Require the live
   `nelyon-main-base-proof` from GitHub Actions in strict mode on `main`.
3. From a checkout with the exact committed runtime bytes and LF line endings
   outside GitHub Actions, the owner control plane calls `promoteProtectedB2OwnerBaseline` from
   `scripts/nelyon-private-authority-cli.mjs` with
   `{ environment: process.env, repositoryRoot: process.cwd() }`.
   Use confirmation `RELEASE_V2_BASELINE_PROMOTE_ONLY`, the approved SHA,
   release ID, preview run ID, exact PR number and head. Supply the pinned
   predecessor policy, runtime closure, and separate owner read and merge
   credentials through the protected local session. The journal verifies the
   current retention, archives the exact PR and postcheck binding, and stamps
   a fenced dispatch before the single exact-head squash. Only the owner
   merge credential needs merge permission.
4. Reconcile with `inspectProtectedB2OwnerBaselineSuccessor` from a checkout of
   the observed protected successor. Set `INPUT_BASELINE_SUCCESSOR_SHA` to
   that exact SHA, use `RELEASE_V2_BASELINE_READBACK_ONLY`, and keep the policy
   pin on the predecessor. The read-only entry checks the original completed
   preview, journal dispatch, exact merged PR and author, owner identity,
   signature, successor policy bytes and fresh provider observations. It may
   be used after loss of the merge response. Keep the stamped intent pending
   if GitHub cannot prove the effect. The journal admits no second merge.
5. With an open consent, update only the protected environment policy digest
   to the verified successor in the owner control plane. Confirm the previous
   value still matches the reviewed predecessor, and verify the exact new
   value after saving. A pin already at the verified successor needs no
   write. Treat any third value as drift. Keep environment administration
   separate from the merge credential.
6. Run protected `release_v2_baseline` to close the dispatched checkpoint,
   then `release_v2_final_plan` on the verified successor. Reconcile all
   receipts before recording `NO_PRODUCTIVE_CHANGES` and closing consent.

## Supabase automatic-deploy cutover

Before the gate commit reaches `main`, open the Supabase GitHub Integration for
project `aewwdlvbwpczqyvkwvvj` and set **Deploy to production** to **OFF**.
Keep the GitHub integration connected. Do not disable the project or other
services.

The protected policy retains the original owner-bound cutover record only as
historical evidence of the one-time cutover. It must never be presented as a
fresh observation of the current setting.

Supabase currently documents GitHub Integration setup and Management API
resources, but not a reliable read field for this production-deploy toggle.
Until such an official observable exists, the permanent contract is:

- expected state: `OFF`;
- declaration: exact protected variable value `OFF`;
- evidence kind: `OWNER_PERSISTENT_DECLARATION`;
- observed state: `UNAVAILABLE`;
- independent verification: `false`; and
- risk treatment: owner acceptance plus all unchanged compensating controls.

Authoritative references: [GitHub Integration](https://supabase.com/docs/guides/deployment/branching/github-integration)
and [GitHub connections API](https://supabase.com/docs/reference/api/v2-list-organization-github-connections).

If Supabase later publishes a reliable API for the toggle, add its independent
observation through a separately reviewed governance change. Do not infer the
toggle from GitHub connection metadata, action history, HTTP success, or the
historical screenshot.

After the controlled push to `main`, verify in Supabase that no automatic
production deployment started. If any automatic deployment appears, stop,
cancel no unrelated work, preserve evidence, and do not dispatch the gate.

## Run plan_only

Choose **Actions → Nelyon controlled production release → Run workflow** on
`main`. Supply the exact 40-character current `origin/main` SHA, a new release
ID, `PLAN_ONLY`, and mode `plan_only`.

The job must produce a canonical manifest and SHA-256. For a governance-only
delta the required result is `NO PRODUCTIVE CHANGES`. The protected `deploy`
job must not be scheduled.
Confirm there are no Supabase migrations, Edge deployments, financial writes,
or BDAG movement attributable to the run.

## Run gate_proof

Dispatch a new unique release ID, the exact current main SHA,
`GATE_PROOF_NO_MUTATION`, and mode `gate_proof`.
The protected job starts without a human review, then re-fetches the approval
endpoint for the current run and attempt and requires a current empty
deployment approval history. It also re-fetches Environment configuration,
branch policies, current main, manifest, and active runs. Any approval,
bypass, reviewer rule, wait timer, branch drift, or concurrent run fails
closed.

Successful proof ends with `GATE PROOF SUCCESS`. It must not set up the
Supabase CLI, read deployment secrets, apply migrations, deploy functions, or
perform finance operations.

## Future release procedure

`release` remains fail-closed while the baseline is candidate, the cutover
state is pending, a resource is unreproducible, the scoped deployment token is
unavailable, or there is no fresh completed physical backup. The reviewed adapter is
`scripts/nelyon-production-snapshot-adapter.mjs`; it uses only fixed Supabase
Management API endpoints, the read-only SQL endpoint, bounded responses,
disabled redirects, zero retries, and sanitized receipts. Its pre/post
snapshots are bound to the exact request, manifest, SHA, run attempt, adapter,
and query fingerprints.

The manifest binds the adapter's repository-relative path and SHA-256. Verify
both values before resolving credentials or opening any network connection.
The production workflow pins the Supabase CLI to `2.120.0`. Function deploys
use the CLI's API bundler (`--use-api`) one function at a time; the trusted
Supabase control plane therefore performs the final bundle. This is a
reproducible governed-source contract, not a claim that a downloadable remote
archive is byte-for-byte identical to a local bundle.

For a separately authorized future production release:

1. verify the exact main SHA and unused release ID;
2. require `SUPABASE_GITHUB_AUTO_DEPLOY_EXPECTED=OFF` and record that the actual
   provider state remains unobservable rather than claiming a live check;
3. run the plan and inspect every changed file, migration, function,
   transitive `_shared` consumer, risk, and blocker;
4. use `RELEASE_STANDARD` or, only for explicitly reviewed sensitive scope,
   `RELEASE_HIGH_RISK`;
5. require the automatic Environment snapshot, main-only branch policy, no
   bypass, no human/timed protection rule, and empty current approval history;
6. require authorization-time revalidation before every mutation;
7. capture the bound pre-snapshot through the fixed read-only transport,
   require a fresh completed physical backup, and reduce the CLI dry-run to an
   exact timestamp list equal to the manifest;
8. apply only exact forward migrations in the manifest;
9. deploy functions one by one by exact manifest name, never by directory or
   timestamp inference; and
10. capture the bound post-snapshot and require all remote, finance, health,
   cron, and security comparisons before
   success.

For every protected gate, the exact declaration is validated without a human
deployment comment. It does not replace SHA, manifest, policy digest, backup,
snapshot, concurrency, Finance, Security Advisor, or postcheck controls.

`video-semantic-index` is a governed transitive consumer of the shared visual
pipeline and must be included whenever that pipeline changes. The release
compiler derives the exact function set from direct and transitive imports;
do not add or omit functions manually. Edge imports used by the affected graph
must be version-pinned and reproducible.

The graph verifier fails closed on implicit `deno.json`/`deno.jsonc`
configuration, unsupported source extensions, CommonJS `require(...)`,
TypeScript `import = require`, and triple-slash references. A governed
function's entrypoint or import-map change is a source change; a `verify_jwt`
configuration-only change is not. Immediately before every function deploy,
revalidate its exact entrypoint, transitive graph, source hash, import-map hash,
and JWT contract. The post-snapshot must then prove that every listed function
advanced version, retained the expected `verify_jwt`, and, when source changed,
has a different sanitized remote source fingerprint. Every unlisted function
must remain unchanged.

Stripe, webhooks, BDAG, ledger, wallet, escrow, private media, moderation,
authentication, `verify_jwt=false`, and financial migrations are always high
risk. High-risk confirmation never overrides drift, ambiguity,
non-reproducibility, baseline, or postcheck failures.

## Concurrent finance reconciliation

Capture complete sanitized transaction and ledger inventories immediately
before and after the release, using database `clock_timestamp()` and the
maximum `(created_at,id)` watermark. The watermark assigns newly created
boundary rows exactly once; it is not the sole change detector.

Compare every pre-existing transaction in both snapshots. This detects
transactions confirmed after the pre-snapshot even when created before it.
Only explicit pending/processing-to-terminal status transitions may change,
and only their status and blockchain confirmation field may differ. Completed,
failed, and reversed historical rows, prior ledger entries, amounts, accounts,
currency, references, and idempotency fields remain immutable.

The owner-reviewed finance baseline additionally binds the schema digest,
complete Premium Finance policy (including its version), Premium table/function
bindings, Premium transaction count, all canonical reconciliation counters,
and the constant `c2_attributed_bdag_movement=0`. Every baseline reconciliation
counter must be zero before mutation. Preserve the stable identity of every
pre-existing ledger account (`id`, hashed owner, type, currency, and creation
time); legitimate new concurrent accounts are allowed but mutation or deletion
of an existing identity is not.

Every completed new or newly confirmed transaction must have matching balanced
debit and credit ledger entries tied to its amount and accounts. Reject any
transaction or ledger metadata containing the current release ID or run ID.
Run all canonical reconciliation functions and require zero mismatches.

Legitimate concurrent count or balance growth is reported separately and is
not a failure by itself. Integrity depends on complete inventory comparison,
allowed transitions, balanced ledger legs, absence of release attribution,
and canonical reconciliation—not on static counters.

Premium Finance must remain exactly disabled: purchases false, subscriptions
false, refunds false, and platform fee 0.

## Content Safety and provider activation gates

The Creator Premium policy package remains a candidate. Its twelve ES/EN
rules are draft and disabled; their package fingerprint and F7 canary plan are
review evidence, not normative approval. Before production activation, the
owner must separately approve the policy authority, permitted/restricted
categories, false-positive handling, appeals, retention, and store/payment
constraints. Never autoapprove or enable these rules from the release job.

The local provider adapter and dry-run do not prove real provider behavior.
Real Gemma/Whisper component validation still requires a verified isolated
Cloudflare account or explicitly approved isolation, trusted owner
authorization bound to the exact SHA/fingerprints, confirmed quota and cost,
and a separate nonzero budget. Private R2/Stream end-to-end validation also
requires isolated synthetic media resources and cleanup authority. Until those
gates are complete, keep fail-closed publication semantics and report real
provider/private-media E2E as pending.

## Failure recovery and rollback

A failed postcheck is a failed release and never advances baseline authority.
Preserve the manifest, digest, authorization evidence, snapshots, and logs.

The workflow captures a sanitized release-observation artifact even when a
mutation or postcheck fails. It includes bounded receipts and state summaries,
never raw snapshots, authorization headers, database credentials, private
payloads, or signed media URLs. A numeric run-attempt value is not sufficient
release attribution: reconciliation checks only exact, labeled release/run
identifiers. Advisor fingerprints exclude volatile observation timestamps so
unchanged findings compare deterministically.

Database correction uses a new forward-only corrective migration reviewed in
a later authorized release. Never perform an automatic destructive rollback.
Edge recovery redeploys previously approved reproducible Edge source through a
new explicitly authorized release. Never infer a rollback artifact from a remote bundle hash
or deploy an unlisted local function such as `bdag-economy`.

### Admin Cloudflare forward recovery

`admin_recovery` is the only canonical continuation when an ordinary
`release` already completed its Supabase post-snapshot and postcheck, but the
protected Admin Cloudflare delivery failed and restored its exact previous
version/routes. It is not a database retry or rollback mode. Dispatch it from
the same approved `main` SHA with a new release ID, exact
`ADMIN_RECOVERY_EXACT_SOURCE` confirmation, and the numeric failed source run
in `recovery_source_run_id`.

The source is selected dynamically; no run ID is embedded in policy. The gate
requires one completed `workflow_dispatch` run on `main`, original mode
`release`, conclusion `failure`, the same approved SHA, successful Supabase
post-snapshot and postcheck, `admin.enabled=true`, and a non-successful Admin
finalize. If the candidate or promotion occurred, the source artifact must
prove a successful exact rollback to the pre-release Cloudflare version and
route inventory. The three exact source artifacts are derived from the source
run attempt and verified by their GitHub artifact metadata, canonical release
manifest/request, sanitized gate observation/postcheck, Admin manifest/build,
and rollback provenance. Missing, duplicate, expired, altered, cross-run, or
cross-SHA evidence fails closed.

The recovery manifest contains zero migrations, zero Edge Functions, no config
change, and no Supabase mutation. A fresh bound read-only `post` snapshot must
prove all three Control Center migrations exactly once, the reviewed
capability/AAL2/ACL/function/index catalog, current Advisor authority, healthy
backup, unchanged Finance policy, and zero reconciliation anomalies. The
workflow never invokes `supabase db push`, `supabase functions deploy`, or
mutating SQL in this mode.

Only after source verification, reproducible double-build equality, optional
equality with the source build digest, and the fresh post-state check may the
workflow capture the current Cloudflare pre-state, upload one immutable version
tagged `nelyon-admin-recovery-<source-run>-<run>-<attempt>`, smoke every exact
artifact, promote that exact version to 100%, apply the exact Admin routes, and
finalize production HTTP/route/version evidence. A failure after candidate
creation restores the exact pre-recovery Cloudflare version and routes and must
itself verify that rollback. The immutable result artifact is
`nelyon-admin-recovery-<run>-<attempt>`. Success does not advance the Supabase
baseline because no Supabase resource changed.

## Creator Premium postcheck recovery

`postcheck_recovery` is the read-only continuation for an exact failed release
listed in `postcheck_recovery.approved_sources`. Every source is bound to its
run attempt, release ID, source SHA, full artifact IDs and digests, canonical
manifest digest, pre/post evidence digests, migration inventory, Edge
attestations, Premium relation-security digest, and legacy counts. A source is
normally eligible only when every mutation step and the post-snapshot succeeded
and only the ordinary postcheck failed. Two reviewed exceptions are pinned. F3
run `40166468648` completed its mutation steps before an un-pinned PostgreSQL
deparser rendered two already-correct `auth.users` foreign keys differently.
F4 run `40268500711` completed its sole migration, changed no Edge Functions,
and then failed the post-snapshot because the static F4 finance catalog
overdeclared inherited functions. Recovery for either exact immutable source may
attest the already-applied state read-only; it cannot repeat SQL or Edge
deployment. Historical artifacts contain sanitized
verification records and evidence digests; they do not contain credentials or
private rows.

Dispatch the canonical workflow from the exact current `main` SHA with:

- `mode`: `postcheck_recovery`;
- `scope_confirmation`: `POSTCHECK_RECOVERY_READ_ONLY`;
- `recovery_source_run_id`: one exact run ID present in the reviewed policy; and
- a new unique recovery release ID.

The plan must contain zero productive resources. After the `production`
Environment boundary, the workflow derives both artifact names from that exact
policy source and downloads them from the selected run. It verifies the full
GitHub artifact IDs/digests, source SHA, request, canonical manifest bytes,
pre/post evidence digests, and the failed-postcheck step shape before opening a
Supabase connection. Caller-supplied artifact names are never accepted.

The fresh capture uses the reviewed Snapshot Adapter with `--phase recovery`.
Its only database calls are the four fixed read-only SQL requests for finance,
cron, protected RPC catalog attestations, and Premium postcheck state. The
remaining reads are fixed Management API health, migration, Edge Function,
Security Advisor, and physical-backup endpoints. Recovery never invokes
Supabase CLI setup, `supabase db push`, migration application, function deploy,
generic SQL, policy writes, secret rotation, or a caller-supplied command.

Success requires the source-specific migration count/latest migration, every
source-pinned Edge version/digest/`verify_jwt` contract, the historical
554-finding Advisor baseline plus the exact individually attested exception
set, exact RPC owner/definer/search-path/ACL/definition evidence, fresh healthy
backup state, Finance OFF with zero canonical reconciliation anomalies and no
source-run attribution, Content Safety fail-closed, the exact Premium relation
security digest, and exact legacy counts. The P2 source `39157300357` requires
341 migrations with `20261018170000_creator_premium_content_safety_p2_evidence_runtime`
latest, `content-safety-scan` v42, relation digest
`055e1a5d6b3d452951a4843a99eb4b6a1bc144f387baa559c3a32c9e0fe674b6`,
and legacy counts `4 / 2 / 2`. Any unknown or missing fingerprint, artifact
drift, RPC attestation change, relation addition or mutation, source-attributed
finance row, missing backup, concurrent release, or production mismatch is a
hard stop.

If an RPC is demonstrated vulnerable, do not add an exception. Create one
focal forward-only corrective migration, prove its negative and positive cases
in the disposable PostgreSQL harness, and use a separately protected canonical
release containing only that correction. Do not reapply B7 or redeploy an
unchanged Edge Function.

The sanitized output artifact is
`nelyon-postcheck-recovery-<run-id>-<run-attempt>` and is retained for 90 days.
`POSTCHECK_RECOVERY_SUCCESS` establishes backend readiness for owner physical
QA; it does not mean `PHYSICAL_PASS`.

## Stop conditions

Stop before mutation if any of these occurs:

- actor, triggering actor, repository, workflow ref, SHA, or main differs;
- baseline or policy digest is candidate, unknown, or mismatched;
- Environment authorization mode, human/timed rules, branch, ID, or bypass
  differs;
- deployment approval history is non-empty, incomplete, historical, or from
  another attempt;
- the persistent owner declaration is missing or differs from expected OFF;
- another production release is active;
- the manifest, artifact, compiler, dependency graph, or source provenance is
  ambiguous;
- required secrets are absent;
- Supabase health, migrations, functions, cron, finance, or security drift;
- any finance write is release-attributed or fails reconciliation; or
- an unexpected automatic deployment starts.

Do not bypass, force, prune, bulk deploy, rewrite history, or weaken a control
to continue.

## Zero-mutation postcheck

For `plan_only` and `gate_proof`, record:

- the before/after project health;
- unchanged migration inventory and latest migration;
- unchanged Edge function versions and source hashes;
- unchanged cron/security inventory;
- unchanged Premium Finance policy;
- complete finance reconciliation with zero release-attributed BDAG movement;
- no new production deployment attributable to the workflow;
- exact GitHub run ID, run attempt, Environment ID, authorization mode, SHA,
  manifest digest, and gate-proof digest; and
- unchanged worktree count, stashes, B5 source, and ROADMAP.

This zero-mutation evidence does not authorize a functional release.

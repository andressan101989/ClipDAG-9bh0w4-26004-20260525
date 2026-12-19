# Nelyon Release V2 Implementation Plan

> **For agentic workers:** use superpowers:executing-plans and test-driven development. The owner assigned execution to Codex, with independent review before protected integration.

**Goal:** Execute B2 under one owner decision, with renewable technical evidence and safe resumption.

**Architecture:** Extend the existing authority issuer and protected deployment pipeline. Derive the release identity from reviewed material, persist ownership decisions and stage receipts, and require provider reconciliation across interruptions.

**Tech stack:** Node 24.21.0, GitHub Actions, R2 S3 and Supabase.

**Spec:** [Design](../specs/2026-12-04-nelyon-release-v2-design.md).

## Global constraints

- Preserve V1 immutable envelopes and historical proof verification. No V1 approval grants V2 rights.
- Require physical COMPLETED backup up to 24 hours old, Vault/Edge MATCH up to two hours old, and actual PostgreSQL TTL.
- Preserve branch protection, least privilege, RLS, financial state and exact B2 source parity. Keep production credentials out of PR CI.

## Work

1. **Material identity.** In `nelyon-private-authority-issuer.mjs`, split reviewed material preparation from proof generation. Test that `computeB2ReleaseMaterialScope(scope)` accepts only exact reviewed fields and rejects technical evidence, misplaced resources, and malformed input. Test that changing the SHA, tree, manifest, baseline, policy or runtime closure changes the identity. Derive `prepareB2ReleaseMaterialScope(input)` from exact Git blobs and expected inventory from the reviewed policy. Preserve the V1 canonical preissuance digest and observation contract.
2. **Consent and durable admission.** Verify the owner's exact decision against the GitHub review API and canonical material identity. Extend the current R2 provider with conditional head transitions and immutable receipts. Test replay, stale leases, wrong owner/project/source, invalid conditional readback and concurrent admission. Ensure revocation and completion are terminal. Test using a controlled clock over hours and days.
3. **Resumption and technical authority.** Integrate V2 in the canonical workflow and release CLI. Verify scope, current consent and live evidence before each admitted stage. Preserve V1 provenance readers. Bind fresh evidence/authority to stable scope and fenced intent. Reconcile migration and function suffixes from exact provider state. Test restart after intent, restart after effect, unresolved calls with unchanged readback, terminal conflicts, and evidence/TTL refresh under a new run.
4. **Protected rollout.** Refresh runtime closure and fixtures. Run full focal suites, isolated renewal/recovery simulation, real Docker/PostgreSQL/pg_cron validation, and independent review. Integrate through protected PR with B2 still unapproved. Verify exact main SHA/tree and protected setup.
5. **Production.** Present the exact authorized resources and material digest for a single owner decision. Verify freshness and execute through the protected workflow. Reconcile provider outcomes, verify finance/security, verify one active cron and an actual worker invocation, promote the protected baseline, confirm the final plan has no productive changes, and close consent.

## Review focus

- Decisions authenticated independently of the executor and rechecked at admission.
- No material scope drift under inventory refresh or descriptor-only commit.
- No second dispatch under ambiguous provider visibility or expired runner lease.
- Closure/digests update from exact Git bytes and legacy paths stay fail-closed.
- Promotion transition applies only to exact verified poststate of the approved release.

## First checkpoint

- Base `a4e7752ac0a191f97ac8228c9621fff5659f6a67`. The remote main was protected. Run `46934912777` failed in OWNER_APPROVAL before the parity expiration. B2 remained absent from the migration ledger, function inventory and cron.
- Implemented public material identity, GitHub decision provenance, a conditional R2 head for persistent consent, and a conservative change to the existing Edge recovery path. V1 public issuance bytes remain on their previous contract.
- The follow-up adds terminal material preparation and review-only modes to the canonical workflow. They cannot enter the plan/deploy jobs. GitHub Environments showed only `production` with a branch rule. The dedicated owner review environment and separate dispatch identity still need protected validation.
- Pending before enabling V2: verify the dedicated review environment and independent dispatch principal, implement automatic consumption of the completed GitHub review, bind trustworthy technical checkpoints and provider mutation admissions to the same conditional head, reconcile exact late provider effects, and wire renewal and retirement through the canonical workflow. Reuse the same isolated branch. Do not consume V1 approval, change production pins or request owner consent for this checkpoint.

## Second checkpoint

- The canonical workflow has a terminal registration mode. It authenticates a completed native owner review, reconstructs the exact material from Git, and records the decision through the conditional R2 head. The verifier and runtime closure are checked before credentials are scoped to the step. Registration has no path to deployment.
- The head records review references, ordered stage intents, fences and verified effects. A distinct run can reauthenticate the original review. An unchanged result after ambiguous dispatch keeps its intent pending. Revocation blocks admission and permits read-only reconciliation of an already admitted effect. A pre-return failure can remove only the exact intent that never yielded a dispatch permit.
- Backup and Vault/Edge evidence refresh independently of the original function count. The existing V1 observation schema and request order remain unchanged. The V2 collector and journal are exercised together under a controlled clock and simulated migration and Edge outcomes. The Edge readback adapter checks exact file bytes and deployment-specific paths in a bounded multipart response.
- Before enabling V2, connect the protected executor to historical prestate, fresh evidence and exact per-effect proof. Validate Supabase source/package lineage on a disposable target and confirm durable history and revocation even if the original GitHub run is removed. Configure and verify the separate owner review environment, technical dispatch identity and journal initialization. The approval scope is still a draft, and neither release nor baseline promotion is enabled by this checkpoint.

## C1 protected executor checkpoint

- The new terminal `release_v2_plan` mode authenticates the original GitHub review and the current protected dispatch, renews technical evidence and records the exact migration plan. The plan compares the approved Git inventory with the live ledger. It has no route to deploy.
- Every dispatch permit references its exact release, intent and fence. The same conditional write that checks revocation marks dispatch. An ambiguous result must be reconciled against observed state before the stage is verified. An undispatched reservation may be released only with its exact intent and fence.
- Isolated CI exercises this recovery with PostgreSQL and a package produced and extracted by the Supabase Edge Runtime. The fixture's version is local. The protected executor still needs an end-to-end proof that compares the managed provider's deployed version and package after a partial failure.
- Resume from the first pending checkpoint after reconciliation. A verified plan records the original ledger and must be independently validated as historical evidence once an applied migration changes it. Mutation readback must prove the successor belongs to the admitted intent. Preserve read-only reconciliation of an admitted effect if the owner revokes consent.
- A new decision validates the independent GitHub dispatch principal alongside the owner review. Before enabling mutations, preserve authenticated decision history independently of workflow run retention and protect the journal from rollback. Recovery still needs the V2 technical authority, gate, mutation, postcheck and baseline bindings.

## Administrative setup before protected rollout

- Configure the dedicated GitHub environment `nelyon-release-owner-consent` with Andrés as the sole required reviewer, self-review disabled, administrative bypass disabled and an exact `main` branch rule. The owner review job needs no production credentials.
- Use a separate repository-scoped dispatch principal. It needs permission to dispatch the canonical Actions workflow. The verification jobs use read-only access to Actions and repository metadata. Pin the verified numeric identity in the repository Actions variable `NELYON_RELEASE_DISPATCHER_ID` so job conditions can read it before environment admission. Pin the verified review environment through `NELYON_RELEASE_OWNER_CONSENT_ENVIRONMENT_ID`.
- Verify the protected closure and policy pins, journal genesis, and durable revocation history before enabling mutation stages. Verify that managed Supabase version and package readback are sufficient to reconcile an Edge deployment on an isolated non-production project. Production credentials must never be supplied to pull request CI.
- Group the setup into one administrative request once the executor and recovery proof are ready. Decide production scope separately after preparing the exact B2 manifest.

## C2 checkpoint and hosted proof

- Preserve the exact plan and the admission gate as content-addressed records in the existing R2 archive. A resumed process verifies saved bytes against the journal and the release identity. A new gate checks the exact live migration ledger, protected environment, active runs and auto-deploy declaration. The plan and gate modes end before provider mutation.
- Before accepting an interrupted Edge deployment, the existing executor requires the exact next version, the reviewed source and configuration, and the provider-reported digest of bytes read from the package endpoint. Read metadata on both sides of package retrieval. Divergence prevents confirming the checkpoint or deploying the rest of the batch. The isolated test uses Docker-compiled bytes with a fixture for hosted metadata.
- Production enablement still requires derived V2 authority at the real migration and Edge dispatch boundaries, exact cron and postcheck proof, baseline verification through the owner control plane, and journal rollback protection.
- The protected `release_v2_authority` mode requires the verified gate, confirms that the migration plan still matches the ledger, and records exact Edge prestate, catalog and Security Advisor evidence. It reuses the reviewed Docker proof and requires fresh backup and parity evidence when admitting the checkpoint. The mode ends before provider mutation.
- Authority preparation also archives the exact migration and cron predecessor. It reconstructs the signed cron and Advisor baseline using fresh RPC attestations and the canonical historical projection. Progress readback rejects an incomplete or divergent ledger and cron transition. Catalog and ACL proof are still required before marking that mutation verified.
- A dispatched effect can recheck its exact intent and fence with newly acquired technical evidence. The guard reads current consent after renewal, rejects clock rollback and retires the permit when the effect returns. The disposable recovery proof invokes it before applying PostgreSQL and writing the Edge package. Production migration and Edge transports still require the corresponding integration.
- The canonical connection supports mandatory rechecks immediately before minting a temporary role and launching the reviewed push when invoked with a mutation guard. That mode leaves provider network bans untouched. The disposable recovery exercises the guard with persistent consent and a real PostgreSQL effect. The V2 production mutation dispatcher still needs to pass the live, fenced guard.

### Hosted Edge target request

- Use one isolated Supabase Free organization named `Nelyon QA` and one project named `nelyon-release-v2-qa`, with no production imports, data, links or credentials. No database, Storage or Vault access is needed. The authorized connection currently shows only ClipDag Pro. Verify the separate organization's quota and a USD 0 project quote before creating the QA project. The owner has authorized the isolated resources within that cost limit.
- Allow one function with synthetic source and no external dependencies. Use a temporary Management API authorization limited to the exact sandbox project with `edge_functions:read` and `edge_functions:write`. Keep it in a private local session or connector. Do not place credentials in chat, Git, PR CI, or production environments. Use administrative access only for separately approved creation and removal.
- Reserve one hour for the test. At a first execution, persist intent and send one deployment. Interrupt after the provider accepts the request. In a new execution, read metadata and encoded package, compare the expected version and exact digest, verify the reviewed source and configuration, and complete the checkpoint. Record the same version on final readback and reject altered version and package proof. Keep the sanitized receipt with the test ref, SHA, version, hashes, and timestamps.
- After retaining evidence, revoke the temporary credential and delete only the explicitly approved disposable project through Settings → General → Delete project. Match the exact approved project ref and name after confirming it contains only the test assets. Leave an existing sandbox in place unless its deletion was separately authorized.

## Protected mutation and journal recovery checkpoint

- The managed QA recovery proof in PR #190 reused deployed version 1 and verified the source and package digests after restarting without an acknowledgement.
- SQL and Edge preparation use the unstamped reservation. The journal records dispatch conditionally, then the executor rereads consent, the fence and current evidence before the provider call. A stamped call can advance only through exact provider reconciliation.
- The brief review-registration step attests the GitHub-authenticated owner decision using Ed25519. The signed decision is stored inside the locked revision. Reconciliation verifies it with the separately pinned key and reads current journal status, including revocation. Subsequent runs use the retained decision if the original GitHub run has expired.
- The registration step reads `NELYON_RELEASE_OWNER_EVIDENCE_SIGNER` from the protected environment. Stage verification reads `NELYON_RELEASE_OWNER_EVIDENCE_PUBLIC_KEY` from the protected configuration. The signer uses PKCS#8 DER and the verification pin uses SPKI DER, both Base64. The key attests the registration service's observation of a native owner review. Maintain both key controls under protected administration.
- GitHub reports the owner-consent environment pinned, restricted to `main`, limited to the owner as reviewer, and protected against self-review and admin bypass. Activation still requires the independent dispatcher pin, verified R2 revision-prefix retention and genesis, the scoped lock-read token, and the attestation key configuration.
- The protected pipeline now models migration and Edge dispatch. Keep the PR in draft until V2 captures and verifies production prestate and poststate, promotes the baseline through the separate policy commit, then verifies a final no-change plan under the same consent. The V1 postcheck authority does not establish these V2 bindings.

## Protected postcheck checkpoint

- Postcheck reconciles the exact migration catalog and the ordered Edge package receipts. A natural tick must link the pg_cron execution, pg_net request and response, and the worker receipt. The result records publication only when the worker reports a verified published count.
- The disposable native proof used pg_cron 1.6.4 and pg_net 0.20.3. A natural tick reached the actual worker entry point, which completed an empty queue. The exact request produced HTTP 200. pg_net recorded the row before worker completion, so the proof records provider observation time separately and does not infer completion from row creation.
- V2 uses a separate exact catalog profile for the signed scheduler dispatch and its private receipt table. Historical V1 catalog rows, Advisor claims and issued authority bytes keep their original validation.
- The Finance readback checks canonical row deltas, the release and recorded workflow identities, current policy, role authority and reconciliation. Unclassified changes block closure. The private predecessor stays in the authority archive. The workflow reports receipt digests.
- Postcheck, baseline readback and the final plan are ordered on the existing journal. A successful terminal observation is checked against evidence freshness before its receipt can advance the journal.
- The baseline proposal is read-only and leaves no dispatch record. Its artifact contains the precise successor policy and the postcheck receipt identities. The owner control plane archives the exact PR, proposal and previous receipts before reserving a fenced dispatch in the existing journal. It revalidates the live permit immediately before requesting a single exact-head squash. An uncertain response leaves the dispatch pending and prevents another merge. The separate read-only successor check allows safe policy pin handoff before the protected baseline and final-plan checkpoints.
- The owner control plane can inspect the exact baseline PR with the read-only `inspectProtectedB2OwnerBaseline` entry. It authenticates a completed baseline preview and current consent, recomputes the policy proposal, and checks the signed policy-only head, separate dispatcher identity and strict main protection. The signature check applies to that policy successor. The diagnostic reports `BASELINE_PR_READ_ONLY_PREFLIGHT` without stamping a dispatch. Before connecting mutation, demonstrate that GitHub enforces the exact approved base during the merge and produces the verified policy-only successor required for readback. Readback checks the owner's verified merge against the recorded dispatch time.
- The `nelyon-main-base-proof` job covers pull requests targeting `main` regardless of changed files. Its GitHub token can read commit ancestry. Preflight requires GitHub's strict up-to-date rule to select that job from GitHub Actions and confirms the successful workflow, pull request, base, and head through GitHub metadata. Exercise the rule in an isolated GitHub repository by merging a disjoint control PR and confirming that GitHub rejects the unchanged target head against the advanced base before enabling the rule on `main`.
- The final plan requires the verified successor, fresh observations and zero productive changes before the journal closes consent. A draft head, a disposable proof or a successful GitHub job is insufficient to claim production completion.

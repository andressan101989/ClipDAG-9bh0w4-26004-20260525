# Nelyon Release V2

## Scope and transition

Evolve the existing production workflow, private authority issuer, R2 provider and B2 recovery validators. Keep existing V1 authority bytes, history and recovery proofs readable. B2 V2 is fail-closed until the new protected entry points and destructive-stage guards are reviewed and shipped together. A V1 approval, run or receipt is never evidence of V2 owner consent.

## Immutable material scope

Use the exact Git-reviewed source, tree, integration base, policy, runtime closure, baseline and canonical public contract. Resolve B2 migration, function sources and configurations, and cron from the existing compiler and descriptor. Bind the exact repository, workflow, environment, project, operations and restrictions and compute the V2 release ID independently of all observations, run IDs, timestamps and provider credentials. Derive expected inventory from the reviewed baseline. Treat a changed inventory or source as drift, never as a new value to silently substitute into the signed scope. Keep technical issuance digests and their attempt/run lineage separately.

## Owner and execution plane

Compare an owner-authenticated GitHub review of the exact material identity with the current verified repository owner ID and the authorization policy. A release workflow token must not be able to produce that review. Prefer a dedicated GitHub Environment review gate for registration, with exact approval text and reviewer, environment and run verified against the GitHub API. Verify the host configuration and reviewer separation before enabling the mode. Keep the current execution environment gates and credentials scoped to the canonical workflow.

Store immutable consent bytes, evidence and receipts on the existing private R2 provider. Keep an authoritative conditional head scoped to the production project. Bootstrap the journal separately from approval registration. A missing head denies registration and requires recovery from authenticated history. Verify monotonic state against immutable history and give the worker only an operation-scoped control interface, without raw journal replacement or delete permissions. Authenticate the owner event and exact reviewed scope before admission. A CAS transition atomically checks live consent, the expected stage, the fencing generation, and the absence of unresolved mutation intent. Revocation and terminal completion are sticky and cannot reopen an existing identity. A revocation that wins admission blocks subsequent calls. Already admitted provider calls are reconciled; the dispatcher processes no further production changes following revocation.

Refresh one eligible physical COMPLETED backup within 24 hours and Vault/Edge MATCH within two hours. Renew provider credentials only through existing protected paths, using the actual remaining TTL and the operation budget. At each production boundary recheck the current head, fresh evidence, manifest and required stage proof. Keep derived authorities temporary and content-addressed. Recovery readers can validate old receipts for attribution, but any additional mutation requires current consent and technical authority.

## Reconciliation and completion

Commit and read back intent before each provider call. Verify the operation and exact readback before recording completion. If the response or runner is lost, an unchanged observation alone cannot exclude an in-flight result. Continue only after exact observed effects, definitive no-dispatch, or a provider-enforced idempotency guarantee. Keep exact prestate and the ordered verified prefix. A GitHub concurrency group complements the R2 fence; an expired runner lease cannot fence a call already accepted by Supabase.

Reuse migration ledger and catalog, function bundle provenance and version, exact cron transition, postcheck and separately protected baseline policy promotion. A successful workflow conclusion alone cannot complete the authority or mark B2 deployed. Close only after production verification and a final no-drift plan. Physical QA remains a separate owner observation.

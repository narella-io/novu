# Narella fork of Novu

Deployment branch: `narella/v3.18.0` (default). Never merge upstream branches;
upgrades are cherry-picks onto a new tag branch:

    git fetch upstream --tags          # upstream = novuhq/novu
    git checkout -b narella/vX.Y.Z vX.Y.Z
    git cherry-pick <first-narella-commit>..narella/v3.18.0
    # resolve, build via scripts/narella-build-and-push.sh vX.Y.Z-narella.1,
    # bump base/novu/values.yaml images.tag in the argocd repo

## The patch series (git log vX.Y.Z..narella/<branch>, `narella:` prefixed)

1. **De-brand** — org-settings usecases: removeNovuBranding defaults true, 402 paywall removed
2. **Google OAuth (api)** — passport strategy + /v1/auth/google routes (AuthGuard on the
   initiation route — Nest middleware string paths do NOT match the /v1 global prefix),
   GOOGLE_OAUTH_ALLOWED_EMAILS allowlist, FRONT_BASE_URL-first callback redirect
   (bundled .env defaults DASHBOARD_URL to Novu's cloud — token must never go there),
   auto-create org (DEFAULT_ORGANIZATION_NAME) / auto-join on login BEFORE token mint
3. **Google OAuth (dashboard)** — Google-only SignIn, ?token= ingest with HARD reload
   (SPA navigate races the initialized auth state), org-list page self-heals no-org tokens
4. **Telemetry** — HubSpot identify no-op (hardcoded portal IDs upstream), Nx Cloud runner
   removed; all other analytics stay env-gated-off in the chart
5. **UI** — auth-page upsell/logo walls removed, user-menu cloud items removed, Google
   avatar from JWT profilePicture, org logo (branding.logo, Narella mark fallback),
   Developer → MCP Server page (env-scoped route!)
6. **De-restriction** — feature-tiers-constants remaps every tier to UNLIMITED at load
   (kills every 402 plan gate api+dashboard); CE hides translations/agents (EE-only
   backends). Upstream e2e tier tests fail by design.
7. **narella-mcp/** — standalone MCP server (workflow authoring for AI clients), see its
   sources; deployed from its own Dockerfile as narella/novu-mcp

## Build

    pnpm install --ignore-scripts    # once; NODE_OPTIONS=--max-old-space-size=8192 if OOM
    ./scripts/narella-build-and-push.sh v3.18.0-narella.N

Every image builds from the fork: api, dashboard, worker (carries the SES-IRSA provider), ws,
and mcp (narella-mcp/Dockerfile). ws stopped being an upstream mirror in v3.18.0-narella.14 —
a mirror cannot carry a dependency fix. `ONLY="ws mcp"` builds a subset.

Dependency security fixes go in `pnpm-workspace.yaml` `overrides:` (pnpm 11 ignores
package.json#pnpm), range-scoped so they only lift vulnerable versions, then
`NODE_OPTIONS=--max-old-space-size=8192 corepack pnpm install --ignore-scripts` (pnpm 11.0.9;
the nvm global pnpm is 9 and must not write the lockfile). narella-mcp has its own npm
lockfile (force-added; `.gitignore` hides package-lock.json) and `overrides`; smoke it with
`narella-mcp/test/smoke.sh` after `npm ci`.

## Held back on purpose: i18next (CVE-2026-63402 / GHSA-6jcc-5g8w-32mx, Medium)

The only fix is i18next 26.3.4; we resolve 23.7.11 (apps/api, apps/worker,
libs/application-generic, enterprise/packages/translation all ask for ^23.7). Do NOT add a
`i18next` override to clear it — 24 and 26 break both call sites
(`apps/api/.../content-templates.controller.ts` initiateTranslations,
`apps/worker/.../send-message.base.ts` initiateTranslations):
- 26.0.0 removed `interpolation.format(value, format, lng)` — both pass one (date formatting);
- `compatibilityJSON: 'v2'` has had no effect since 24.0.0 — v2 plural keys (`key_plural`)
  stop resolving, silently, in rendered notifications.
The vulnerable path is `deepExtend` via `addResourceBundle(..., deep=true, overwrite=true)`;
first-party code never calls `addResourceBundle`/`addResources` (git grep, 2026-12-01), and
both i18next call sites run only when `NOVU_ENTERPRISE=true`, which the argocd novu chart does
not set. Reopen if NOVU_ENTERPRISE is switched on or anything calls addResourceBundle: then the
upgrade (format -> i18next Formatter `.use()`, translations converted to v4 plural JSON) is
real work, not an override.

## tar 8 on apps/api, bcrypt 6 (narella.28; was "Held back on purpose: tar 8", inventory run 1555)

17 of the 18 tar rows on novu-api (GHSA-wpwg-r92p-fjjh, -rgjp-p5j7-w36x, -mhqm-9wj8-w7r4,
-7c32-79xj-j3jp and the other symlink/PAX advisories) are fixed ONLY in tar 8.0.x; the 18th,
GHSA-ph3c-p786-j4rp, in 7.5.24 (narella.27). tar 8.0 is a new API (CHANGELOG "8.0 / Breaking
changes": no Node streams or callbacks, `Parser` is a push/next state machine and does not
decompress, `ReadEntry` is Response-shaped, subpath exports removed, node >= 22), so this was a
port, not an override. Three parts:

1. **`apps/api/.../skills/github-skill-bundle.ts`** reads the GitHub tarball with tar 8's
   `entries(response.body)` (the README's replacement for `new Parser()` + `'entry'` events; it
   gunzips, and pulls input only as entries/bodies are asked for, so memory stays one entry).
   Same safety checks in the same order. Two things tar 8 does differently and the port
   handles: an unread body is skipped (no `resume()`), and a cut-off body is only a
   `TAR_BAD_ARCHIVE` WARNING with a short body — so `readEntryBody` refuses a body shorter than
   its header's size (else a truncated download yields a silently short file). The byte budget
   is now checked against the header size BEFORE buffering. First unit test for this file:
   `github-skill-bundle.spec.ts`, real tar 8 archives through a stubbed `fetch`.
   The e2e helper in `agents/e2e/upload-custom-skill.e2e.ts` reads `create()`'s web stream.
2. **apps/api declares `tar: ^8.0.2`**; the override is now `tar@<8.0.0: ^7.5.24`, which lifts
   every spec BELOW 8 to 7.5.24 and leaves the api's `^8` alone (a bare `tar:` key would force
   the api back to 7). Stays on 7, deliberately, because they use tar 6/7's stream API and
   none of them reaches an image: the root `tar ^7.5.21` (`scripts/pnpm-context.mjs` STREAMS
   THE API IMAGE'S BUILD CONTEXT through tar 7 `create()` -> Node stream -> stdout; porting it
   would change the founder's build path for no image row), the `packages/novu` CLI (imports
   `tar` undeclared, resolves the root's 7; published CLI, not in any image), and nx-cloud
   19.1.0 (declares exact `6.2.1`; root devDependency). 8.0.2 is the newest tar 8 that clears
   `minimumReleaseAge` (3 days) as of 2026-12-02; 8.0.3-8.0.5 arrive with the next install
   after their age passes.
3. **bcrypt 5.0.1 -> 6.0.0** (apps/api and libs/testing). bcrypt 6 replaced node-pre-gyp with
   prebuildify: prebuilt binaries for linux-x64/arm64 glibc AND musl ship inside the package
   and `node-gyp-build` loads them, so `@mapbox/node-pre-gyp` (and its stream-mode
   `tar.extract`) leaves the lockfile entirely. Same C++ bcrypt (6.0.0's changes: drop node
   <= 16, prebuildify, node-addon-api 8, ES syntax). Proven before taking it: 48 passwords
   (ascii, multi-byte, 72/73/300 chars, empty, random) hashed by 5.0.1 verify under 6.0.0 and
   vice versa, same salt gives byte-identical hashes, `$2a$` (bcryptjs) hashes verify, wrong
   passwords refused (430 checks, 0 failures). `auth/usecases/login/bcrypt-compat.spec.ts`
   pins hashes made by 5.0.1 so a future bcrypt change that cannot read stored passwords goes
   red instead of locking users out.

Result: `pnpm why tar --filter ./apps/api --prod` -> tar 8.0.2 only; worker and ws have no tar;
no `@mapbox/node-pre-gyp` anywhere in the lock. Reopen if a new api dependency pulls tar < 8
(the `tar@<8.0.0` key would lift it to 7.5.24 and reintroduce the 17 rows) — check with that
`pnpm why`.

## Held back on purpose: mongodb driver (CVE-2026-126837 / GHSA-qmhq-mh7j-xr7c, Critical)

Vulnerable range is `>=3.3.3 <7.8.0`; the only fixed release is 7.8.0. There is no 6.x backport:
6.22.0 (2026-11-02) only makes `timeoutMS` a no-op (CVE-2026-119179), and its release notes do not
mention the SRV fix. The lock holds three copies, all 6.x (checked 2026-12-16, narella.29):
- 6.20.0 <- mongoose 8.24.8 (`~6.20.0`; every 8.x up to 8.24.15 pins the same) <- libs/dal,
  enterprise auth/billing. api, worker, ws.
- 6.21.0 <- better-auth / @better-auth/mongo-adapter and @langchain/langgraph-checkpoint-mongodb
  1.3.4. api, worker.
- 6.8.0 <- @pulsecron/pulse 1.6.8. api, worker, ws.
Do NOT add a `mongodb: ^7.8.0` override to clear it: that puts driver 7 (bson 7) under mongoose 8,
which mongoose does not support. The supported route is mongoose 9 (`mongodb ~7.9`), a major
upgrade of libs/dal that needs its own change and a run against a real MongoDB.
Exposure: the flaw is in SRV lookup, so only `mongodb+srv://` connection strings are affected
("Applications using mongodb:// connection strings are not impacted" -- the advisory). The Narella
deployment's MONGO_URL is `mongodb://...@novu-mongo.novu.svc...` (argocd base/novu
external-secrets.yaml). Reopen if MONGO_URL ever becomes `mongodb+srv://`, or when mongoose 8
ships a driver with the fix.

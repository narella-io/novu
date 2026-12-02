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

## Held back on purpose: tar 8 (17 node-tar advisories, High; inventory run 1554)

17 of the 18 tar rows on novu-api are fixed ONLY in tar 8.0.x (GHSA-wpwg-r92p-fjjh,
-rgjp-p5j7-w36x, -mhqm-9wj8-w7r4, -7c32-79xj-j3jp and the other symlink/PAX advisories). The 18th,
GHSA-ph3c-p786-j4rp, is fixed in 7.5.24, which narella.27 takes (`tar: ^7.5.24`). Do NOT raise
the override to 8 — tar 8.0 is a new API (CHANGELOG "8.0 / Breaking changes": no Node streams,
no callbacks, `Parser` is a push/next state machine, `ReadEntry` is a Response-shaped object,
subpath exports removed, node >= 22), and a bare override forces it onto every consumer:
- `apps/api/.../skills/github-skill-bundle.ts` pipes the GitHub tarball into `new Parser()` and
  uses `parser.on('entry')` / `entry.resume()` / entry `data`+`end` events — all gone in 8;
- bcrypt 5.0.1 -> `@mapbox/node-pre-gyp` 1.0.10 `lib/install.js` extracts the prebuilt binary
  with stream-mode `tar.extract` — gone in 8 (breaks bcrypt's install in the image build);
- `scripts/pnpm-context.mjs` (`create`), `packages/novu` CLI (`tar.x` + default import), and
  nx-cloud 19.
Exposure today: the api's tar parse path is the agents "import skills from GitHub" feature
(parse-only — no extraction to disk, so the symlink-escape advisories do not apply to it; the
PAX/framing/DoS ones do). The way out is real work, not an override: port
github-skill-bundle.ts to the tar 8 `Parser` push/next API, give apps/api `tar: ^8` while
scoping `@mapbox/node-pre-gyp>tar` to 7, and drop bcrypt's node-pre-gyp chain (bcrypt 6 ships
prebuilds via node-gyp-build) so no tar 7 reaches the api image.

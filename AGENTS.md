# AGENTS.md: Accounted

Swedish accounting SaaS: double-entry bookkeeping under Swedish accounting law (Bokföringslagen) for sole traders (enskild firma) and limited companies (aktiebolag). Multi-tenant: users belong to companies via `company_members`; `teams` group companies for consultants.

This file is the entry point for Codex and other agents that do not read `CLAUDE.md` on their own. It deliberately does not duplicate the project rules: an earlier copy drifted from `CLAUDE.md` within weeks. Read `CLAUDE.md` first and follow it as written.

## Source of truth: `CLAUDE.md`

`CLAUDE.md` at the repo root holds everything that applies to every agent, and it wins whenever this file and it disagree:

- **Hard Rules**: the seven accounting invariants (the two sanctioned correction paths, storno and inline rättelse; engine-only journal writes; balanced entries; period locks; document retention; money math; account numbers as strings) and the general prohibitions (migrations, extension imports, dependencies, the gnubok → Accounted rename, diff scope, no em or en dashes).
- **When Uncertain**: ask instead of guessing; Swedish domain questions go through the `swedish-*` skills in `.claude/skills/`, never training data.
- **Definition of Done**: lint, tests, pg-real tests for database behaviour, both locales, `skills:generate`, `check:guards`, conventional commits, and a pull request that follows `.github/CONTRIBUTING.md`.
- **Commands**, **Architecture** (tenancy resolution, application-side MFA and `withRouteContext`, event bus, Supabase clients, legal forms, extensions, the 150+ MCP tools), **Repository Map** and **Testing**.

Do not copy sections from `CLAUDE.md` into this file; link to them instead.

## Contributions made with an agent

`.github/CONTRIBUTING.md` has the policy for AI-assisted pull requests: disclose the assistance, a human author reads every line and answers for it, small focused PRs with tests, and no bulk or autonomous agent PRs from outside contributors.

These apply to Codex sessions run by Emil (Mattsson) and were added 2026-07-21; they are not in `CLAUDE.md` because they describe one operator's environment rather than the product. Keep them here.

- **Apply migrations only to the `erp-base` Supabase project's `staging` branch.** Never apply migrations to a local database or a locally hosted Supabase instance.
- **Never write to the `erp-base` Supabase production database without Emil's explicit approval for the specific write.** Production reads are allowed, including fetching data for a requested account, but no INSERT, UPDATE, DELETE, DDL, migration, mutating RPC, repair, seed, or other state-changing operation may run until Emil has clearly said okay. Do not infer approval from a request to investigate, diagnose, fix code, or fetch data.
- **Never write directly to the `main` branch without Emil's explicit approval.** Do not commit, push, merge, or otherwise update `main`; use a feature branch unless Emil clearly approves the specific main-branch write.
- **Never open, start, or run Docker locally.** Do not run Docker commands or commands that start Docker-managed services.

The Emil / `erp-base` rules above do **not** apply to the tibbis fork. Follow [Fork: Vercel and Supabase](#fork-vercel-and-supabase) when the operator asks to sync the fork or when schema drift is blocking accounting.helle.cc.

## Fork: Vercel and Supabase

`tibbis/accounted` is the fork behind [accounting.helle.cc](https://accounting.helle.cc). The app runs on Vercel Hobby. The database is that deployment's own Supabase project. There is no Oracle VM and no Docker database in this setup. Do not SSH to `accounted-oracle`, and do not run Docker to sync this fork.

A git merge and the Vercel deploy update application code only. They do not run `supabase/migrations/`. Schema drift is the usual failure after a fork sync: PostgREST answers with "Could not find the column/function/table in the schema cache", MCP tools fail, and booking and invoice paths break while the UI still looks current.

### When to run it

- When the operator asks to sync the fork with upstream.
- When live errors on accounting.helle.cc name missing columns, RPCs, or tables that exist in `supabase/migrations/` on the deployed revision.

### Hard rules

- Never edit an existing file under `supabase/migrations/`.
- Never invent DDL. Apply the repo SQL.
- The project ref in `.github/workflows/migrations-production.yml` (`pwxtzglxptnnvjrpixpg`) is upstream production. That workflow does not run on this public fork. Never point a migration, `db push`, or any write at that ref or at the `erp-base` project.
- The fork database is the Supabase project whose URL is `NEXT_PUBLIC_SUPABASE_URL` in the Vercel production env. Confirm that ref from Vercel or the Supabase dashboard before any write. Do not guess it.
- Keep local WIP out of the sync commit; stash before merge if needed.

### Procedure

1. **Code sync.** On the fork checkout: fetch `https://github.com/erp-mafia/accounted.git` `main` and `origin`, then merge into `main` the way earlier syncs did (`merge: sync tibbis/main with erp-mafia/accounted main`). Keep fork-only behaviour: the per-company invoice From, push notifications, the bookkeeping digest, and the Vercel deploy job. Push `origin` when the operator asked to ship. A push that adds or changes `.github/workflows/` needs a GitHub token with the `workflow` scope (`gh auth refresh -s workflow`); a token with only `repo` is rejected.
2. **App deploy.** Push to `tibbis/accounted` `main` runs the `deploy-vercel` job in `.github/workflows/docker-publish.yml`. It builds on the runner and deploys `--prebuilt` to the Vercel scope `personal-tibbe`. Confirm the deployment for that commit is live before calling the sync done.
3. **Schema.** When the operator asks to catch the database up, run `supabase db push` against the fork's own Supabase project from step "Hard rules". Probe first (`migration list`, then the missing tables, functions, and columns). Apply in filename order. Stop and investigate a failure in the middle of a chain (SIE job backbone, bank booking locks, assets). If an earlier hand-fix already added some columns, apply the rest of that migration (functions, indexes, grants) rather than re-running the whole file and aborting.
4. **Verify.** Re-hit the failing path: MCP `accounted_get_agent_briefing`, a report that uses `acquire_sie_period_read`, create or send an invoice, categorize. Confirm HTTP 200 rather than schema-cache errors.

### What "done" means

Git is merged and pushed, the Vercel deployment of that commit is live, and the fork's Supabase has the migrations that commit's code reads. Remaining failures that need an older migration are listed with the blocking filename. Do not claim the fork is synced while schema-cache errors remain on the reported paths.

## Path-specific guidance (`.claude/rules/`)

The files below are the shared source of truth for path-specific guidance. Claude Code loads them through their `paths` frontmatter. Codex does not interpret that frontmatter, so before reading, editing, reviewing, or otherwise working with a matching path, read and follow the listed rule. Do not duplicate the rule bodies here.

- `.claude/rules/design.md`: design system, locked tokens (`src/app/**`, `src/components/**`)
- `.claude/rules/i18n.md`: sv/en conventions, "stays Swedish" surfaces
- `.claude/rules/api-routes.md`: `withRouteContext` route pattern, endpoint map (`src/app/api/**`)
- `.claude/rules/database.md`: migration rules, key tables/RPCs/triggers, pg-real (`supabase/migrations/**`)
- `.claude/rules/mcp-server.md`: MCP tool authoring, staged-operation pattern, OAuth 2.1 connector auth
- `.claude/rules/bookkeeping.md`: BAS accounts, VAT treatments/rutor, `src/lib/core/` services
- `.claude/rules/legal-forms.md`: capability profiles, never `=== 'aktiebolag'` at call sites; contract in `docs/LEGAL-FORMS.md` (`src/lib/company/**`, templates, year-end, import)

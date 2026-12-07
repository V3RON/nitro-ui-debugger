# Common rules for every task (read this first)

- **Repo:** your worktree of `nitro-ui-debugger` (public GitHub repo). First step: `git switch -c task/T<n>-<slug>`. Commit only on that branch, Conventional Commits, the configured git identity, no AI author or co-author trailers. Never push.
- **Public repo:** commit no absolute local paths (write `~/…` or repo-relative), no personal data, no tokens.
- **Sources of truth:** `SPEC.md` wins. Machine rules: `ORCHESTRATION.md` §4 (disk ≥ 8 GB before native builds; no simulators/emulators unless your brief says so; never touch `~/simlock`, `~/Projects/pitlane`, the Bun cache; no global installs; no publishing; pinned versions).
- **Ownership:** edit only the paths your brief lists. You may add devDependencies to your own `package.json` and run `bun install` at the repo root; the orchestrator resolves `bun.lock` conflicts at merge. Anything else outside your paths: stop and explain in your report.
- **Spec seems wrong or silent:** don't edit `SPEC.md`. Pick the most conservative option, mark it `// SPEC-GAP: …` in code, list it in your report.
- **No subagents.** Do the work yourself.
- **Finish with** a commit on your branch, then a report with these sections: Summary, Files, Checks (exact commands + output, trimmed only in the middle of long logs), Spec gaps, Deviations, Open risks.
- Also read `orchestration/deviations.md` (decisions already made).

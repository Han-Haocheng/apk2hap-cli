# apk2hap

> **Two run forms**: published `apk2hap <cmd> …` (npm install; the second `--version` line is the build sha, traceable to a commit) and source-tree dev `node cli/<cmd>.ts …` with identical flags. Commands below use the published form.

[Repository README](https://github.com/Han-Haocheng/apk2hap-cli/blob/main/README.md) · [Chinese](SKILL.md)

A short skill for source-tree to HAP execution: judge the stack first, then follow five steps; an APK is only fingerprinted and handed off (decompilation belongs to the external REA MCP). The CLI does the mechanical work; the agent only judges and handles exceptions.

## When to use / when not to
- Use for pure-logic modules that can produce golden evidence and sync repeatedly.
- Use when UI must be replaced by ArkUI and target pages fall into one of the 9 measured patterns.
- Use when you need fail-closed gates and a handoff-capable stack verdict (0/5/6 all produce artifacts).
- Do not use to decompile an APK for source: this skill only fingerprints and hands off; decompilation belongs to the external REA MCP.
- Do not use for reflection/pluginization, gestures/animation, or modules that cannot produce a golden.
- Do not use for signing/config/packaging-only work that does not migrate code.

## Core loop (5 steps)
1. **Stack verdict**: `apk2hap port --src <project> --stages analyze`, then read `out/logs/stack-gate.json`. Only 0 continues; handle 1/2/5/6 by exit code; on 0 still read `blockers` and `verdict.json`; `--skip-stack-gate` is debug-only.
2. **Scope**: `apk2hap analyze-coupling --root <src> --lang <id> --scoped` (same source as port analyze); gate units, denominator scope and conflict handling are in [references/decision-rules.md](references/decision-rules.md); an unscoped denominator is not gate evidence.
3. **Closure and golden**: `apk2hap extract-closure --root <project> --entry <file> --lang <id> --out out/<case>/closure --report out/<case>/closure.json --closure-mode minimal` -> `apk2hap pack-context --closure out/<case>/closure --out out/<case>/context.md` (before gen-golden) -> `apk2hap gen-golden`; record `closureMode` and `closureSha256`; `package-complete` / `full` are optional/risky only; no golden, no acceptance, and rerun an existing golden into a temporary `--out` to compare sha256.
4. **Transcription**: `apk2hap transcribe-pack --closure <dir> --out out/transcription --golden <golden.json>` -> write TS from `agentSlots` -> `apk2hap adapt-arkts --src <ts> --out <ets> --ets --fail-on-residual` until residuals are zero; never write `blocked` slots, record dispositions for `manual` slots; a mapping hit is not completion.
5. **Verify and build**: L6a behavioral comparison `apk2hap verify-fidelity` first (100%, no MISSING); L6b compile/install acceptance `apk2hap diff-gate` / `apk2hap lint-arkts` / `apk2hap reachability-probe`; L5c packaging `apk2hap build-hap`. A green L6b does not prove equivalence, and neither substitutes for the other.

## Exit codes and signals
- 0 continues (still read `blockers` / `verdict.json`); 1 execution/artifact failure; 2 unjudgeable, supply `--src`/`--stack-input`; 5 external route, hand off and read all limits; 6 terminates.
- Priority **2>1>5>0>6**; 5 before 6; 6 requires no external route; SKIP is not a pass. Full semantics: [references/decision-rules.md](references/decision-rules.md).
- `case` and the orchestrator also use 0/1/2/3: 0 all PASS/WARN (only optional SKIPs); 1 any FAIL; 2 usage or environment error (unknown case/stage, a bad `APK2HAP_CODE_ROOT`; stderr carries the reason plus an "already tried" list); 3 no FAIL but a non-optional stage SKIPped for a missing external precondition (`EXIT_NOT_READY`) - neither a pass nor a tool fault.

## Hard rules
1. No golden, no trust; regenerate a stale golden (sha changed) before transcription.
2. Gates are fail-closed: SKIP and FAIL are equally unacceptable; never record a "known failure" or hand-edit logs.
3. Automatic-transcription admission uses **slice-level ROI** (`autoLines >= setupCost` and `closureFiles <= 20`; a project-level `verdict=low` is not a stop); the rules are in [references/decision-rules.md](references/decision-rules.md).
4. A mapping hit is not automatic completion: `kind`/`automation` only separate mapped/manual; `manual-only` / `architecture` keep a human slot; `blocked` comes only from blocked closure files/slots.
5. Layers hand off through on-disk artifacts (closure, task pack, golden, report, HAP); a missing artifact means the work is not done; one module, one layer, one write scope.
6. Every rollback carries the artifact path plus raw gate output; never pick the prettier number or edit the golden to fit a diff.

## UI: whole-template replacement, components before templates
- 231 measured pages cluster into **9 measured patterns** (7 mechanically reusable, 2 specialized and non-generatable), covering 96.1%; the remaining 9 pages are page-by-page custom work.
- Custom component calls account for 56.9% of page code lines; templates cover at most 43.1%, actually generate about 25.6%, and 17.2% logic lines still need humans.
- Order: (1) rewrite Top50 components against [rules/ui-component-contracts.md](https://github.com/Han-Haocheng/apk2hap-cli/blob/main/rules/ui-component-contracts.md); (2) apply the 9 page templates from [rules/ui-arkui-patterns.md](https://github.com/Han-Haocheng/apk2hap-cli/blob/main/rules/ui-arkui-patterns.md); (3) fill the 17.2% logic lines. Templates provide page skeletons and component call sites only, never component internals.
- Templates first inline component calls into the skeleton and multiply rework; output must pass L5c build/lint/reach; `apk2hap ui-skeleton` only turns a single Compose `.kt` into a structural skeleton with `manualPoints`, and every disposition is registered in the generated human-points section of `mapping.md`.

## Where the details live
- Layer contracts and the full command set: only the skill's bundled [references/layers.md](references/layers.md) (L1–L6 and X) and [references/commands.md](references/commands.md) (every subcommand and artifact; parameters via each CLI `--help`); the body does not expand L1–L6.
- Decision rules (three settled measurement clauses, slice ROI, exit codes, 0 != no blockers, mappings, golden): [references/decision-rules.md](references/decision-rules.md).
- Failure handling, human intervention, case checklist: [references/operations.md](references/operations.md).
- Sub-agent slice pipeline (inline dispatch + ten-step table): [references/slice-pipeline.md](references/slice-pipeline.md).
- Run forms at a glance: install/upgrade with `npm pack --pack-destination /tmp` -> `npm i -g --prefix "$HOME/.local" /tmp/apk2hap-cli-*.tgz`; `apk2hap --version` prints `apk2hap-cli <ver> (<package root>)` then `build <12-char sha>` (a source tree without `dist/build-info.json` prints `build source`; a dirty worktree adds a marker); the installed-form self-check `node scripts/pack-install-check.mjs` must exit 0. Command table: [references/commands.md](references/commands.md).
- Run baseline: read-only data ships with the code package (`cases/`, `rules/`, `templates/`, `adapters/`, `skills/`); run artifacts and logs land in the **caller cwd** - a stages subprocess runs with cwd = caller cwd, while a **runner subprocess keeps the package root as its cwd** (relative paths in its script resolve against the package root) and the CLI appends `--out-root <caller cwd>` so its artifacts still land there; the install directory must never be written.
- Case corpus and cache key: `--case` resolves absolute path -> `--cases-dir`/`$APK2HAP_CASES_DIR` -> `<cwd>/cases/<v>` -> `<cwd>/<v>` -> bundled `codeRoot/cases`. **That order applies to `--case` only**: `--list` has a single discovery base - the `--cases-dir`/`$APK2HAP_CASES_DIR` directory, defaulting to the bundled `cases/`; it never scans `<cwd>/cases` or `<cwd>/` (a missing base exits 2), so checking whether an external case exists requires an explicit `--cases-dir` (confirm against `--help`/`--json` output); the report's `casesSource` must not be `codeRoot`; `apk2hap case --case <id> --digest --json` yields `caseSha`/`toolSha`/`digest` (digest only, no stage runs, no `out/`). Details: [references/operations.md](references/operations.md).
- Failure triage and probe: a FAIL stage `summary` already carries the last 3 stderr lines plus the absolute log path (`out/logs/case-<id>-<stage>.log`); `reachability-probe --strip-signing` (off by default) strips the copy's `signingConfigs`, signing/profile failures are counted in `signingErrors` and never in `arktsErrors`, but `pass` stays false while any remain and `errors[]` is kept in full.
- Terms: `residual` (verdict whitelist module) != `residuals` (adapt leftover files).

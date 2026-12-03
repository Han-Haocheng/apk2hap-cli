# apk2hap-cli

**Status: v0.2.2 · pre-1.0 · Node >= 22.13 · MIT**

Source-level APK→HAP migration pipeline for HarmonyOS ArkTS: judge the route, cut a minimal
compilable closure, prove logic modules equivalent by golden replay, replace UI with ArkUI
templates, gate build / sign / device fail-closed. APK input is fingerprint-only for stack
judgement — decompilation runs in an external REA MCP, never here.

## 1. Capability scope (L1–L6 + X)

| Layer | Produces | Exit criterion |
|---|---|---|
| **L1** triage and scope | route verdict, minimal closure, context pack | verdict not `low`; closure dir + `context.md`; `closureMode` / `closureSha256` recorded |
| **L2** semantic transcription | golden data, replayed TS, `actual.json` | golden stable across two runs, `residuals=0` |
| **L3** platform API mapping | `mapped` / `manual` / `unmapped` hits | no leftover Android symbols in `.ets` |
| **L4** UI adaptation | ArkUI skeleton plus `manualPoints` | every `manualPoint` recorded in the mapping doc |
| **L5** engineering and build | HAP, signed HAP, device evidence | `BUILD SUCCESSFUL`; signed HAP installable; signing never bypassed |
| **L6** behaviour verification | fidelity / diff / lint / reachability reports | fidelity 100% with no MISSING, lint 0 ERROR, `arktsErrors=0` and `signingErrors=0` |
| **X** orchestration | stage report and per-stage logs | no FAIL and no SKIP (WARN allowed) |

L6b green does not prove L6a: behavioural equivalence is only shown by fidelity 100%.

## 2. Install and upgrade

The published form needs a build — `bin` points at `./dist/bin/apk2hap.mjs`, and `dist/` is
produced by `scripts/build-dist.mjs`, which `prepack` runs.

```bash
npm pack                        # -> apk2hap-cli-0.2.2.tgz (prepack builds dist/)
npm i -g --prefix "$HOME/.local" apk2hap-cli-0.2.2.tgz
apk2hap --version               # line 1: apk2hap-cli 0.2.2 (<prefix root>)
                                # line 2: build <12-hex sha>
```

`--prefix` is any writable prefix; the binary lands in its `bin/` (here `~/.local/bin/apk2hap`),
and this release was verified only in a temp prefix. The second `--version` line comes from
`dist/build-info.json` (12-hex git sha, plus「工作树有改动」when dirty); without it, `build source
（未构建）`. Upgrade by repacking and reinstalling — there is no self-update. In a source tree run
`node bin/apk2hap.mjs <cmd> …`; `node cli/<cmd>.ts …` is equivalent. `package.json` declares no
`dependencies` (devDependencies only: `@types/node`, `esbuild`, `typescript`).

Installing also drops the bundled skill into an agent skill directory: by default
`~/.agents/skills/apk2hap/`, or `~/cc-switch/skills/apk2hap/` when `~/cc-switch/skills` exists;
`APK2HAP_SKILLS_DIR` overrides both (a leading `~` is expanded). Each install replaces the whole
`apk2hap/` directory (no stale files from older versions) and writes `.install.json` (version,
timestamp, source). Skip it with `npm install --ignore-scripts` or
`APK2HAP_SKIP_SKILL_INSTALL=1`; reinstall by hand with `node bin/install-skills.mjs`
(`--dry-run` / `--json` available). A failed skill install never fails `npm install`.
npm itself may block install scripts (`postinstall`) unless the package is allowed to run them
(npm 12 does this by default). That only delays the skill: the first `apk2hap` command silently
performs the install when the marker is missing or its version differs, so a blocked `postinstall`
self-heals on first use (`node bin/install-skills.mjs` remains the explicit manual path).

## 3. Quick start

```bash
node bin/apk2hap.mjs --help                 # usage and the full command list
node bin/apk2hap.mjs --list                 # JSON: name / description / file per subcommand
node bin/apk2hap.mjs case --list --json     # read-only: discovered cases, stages, readiness
```

All three exit 0. `--list` reports **34** subcommands and is the source of truth (`scripts/pack-install-check.mjs`
asserts the installed count matches it). To judge a tree instead, `node bin/apk2hap.mjs detect-stack --root <dir> --json`
writes `out/stack/verdict.json` and exits 0/1/2/5/6 (§5).

## 4. Subcommands

| Domain | Command | What it does | Typical artifact |
|---|---|---|---|
| Judge / triage | `detect-stack` | L1 route verdict from a source tree or an APK's central-directory entries | `out/stack/verdict.json` (`stack-verdict/3`) |
| | `analyze-coupling` | Auto-transcribable coverage per language; `--scoped` gives the numbers `port` gates on | report (`--json`); only scoped results are gate-grade |
| | `triage-boundary` | Splits low-API Kotlin files by platform coupling and ranks candidates | funnel counts + top-N report (`--json` / `--md`) |
| | `assess-conversion` | Four-class conversion ratio; evaluates, never converts | `out/conversion-share/{tool,conservative}-report.{json,md}` |
| Closure / context | `extract-closure` | Minimal compilable JVM closure from an entry point | closure dir + `--report` JSON (`closureMode`, `closureSha256`) |
| | `pack-context` | Deterministic Markdown context pack for transcription | `out/context.md` + `out/context.json` |
| golden / fidelity | `gen-golden` | Generates golden data and enforces stability: two runs must match byte for byte | `golden.json`, written only when stable |
| | `verify-fidelity` | Compares golden against actual item by item; must be 100%, no MISSING | comparison report (`--json`) |
| | `diff-gate` | Allowed-diff gate: only type-only and import-path changes | report JSON (`--report`) |
| Transcribe / adapt | `transcribe-pack` | Semantic transcription task pack (`agentSlots` + prompt) | `out/transcription/transcription-task.json` + `prompt.md` |
| | `adapt-arkts` | Mechanical ArkTS codemod, type layer only | adapted `.ets` dir + `--report` |
| | `arkts-fix` | High-confidence repairs on `adapt-arkts` output (prototype, not wired into `port`) | repaired output copy dir |
| | `ui-skeleton` | Compose page → ArkUI skeleton (MVP, whitelist heuristics; not a codemod) | `<Name>.ets` + `mapping.md` under `--out` |
| | `resource-map` | Android resource / Manifest / permission / Ability mapping, conservative | mapping fragments + `--report` |
| | `dependency-advisor` | Android dependency and API replacement work list | `out/dependency-advisor/dependency-worklist.{json,md}` |
| | `arkts-query` | Offline lookup of ArkTS / HarmonyOS API declarations and Android equivalents | index under `out/arkts-index` |
| Build / sign / device | `build-hap` | Builds the HAP unsigned; `BUILD SUCCESSFUL` is the pass line | log `out/logs/build-hap.log` |
| | `sign-hap` | Local signing via SDK 26 `hap-sign-tool.jar`, optional install / launch / screenshot | signed HAP at the required `--out` path |
| | `device-test` | Device check / install / launch / hilog / screenshot; install errors map to the AGC fix, signing never bypassed | report JSON + `out/logs/device-test.log` |
| | `ui-check` | Device UI verification: dumpLayout tree, non-black screenshot, before/after diff, hilog | snapshots in `out/ui-check/<bundle>/` + report |
| | `check` | Normal build plus a whole-`src` reachability probe in one command | uncompiled list JSON (`--report`, outside `--project`) |
| | `reachability-probe` | Full reachability gate on a temp copy with probes injected | report JSON (`--keep` keeps the copy) |
| | `lint-arkts` | Builds in-project and classifies ArkTS errors by rule | `out/logs/lint-arkts.log` |
| | `doctor` | Environment and project precheck, PASS / FAIL / WARN / SKIP per item (a fixed item set; missing tools become SKIP with a reason instead of disappearing) | `--json` / `--report`; proceed only when there is no FAIL |
| Reports / tools | `port` | Stage orchestrator; runs pipeline stages in order | `out/port-report.json` + `out/logs/<stage>.log` |
| | `case` | Case runner over `cases/` or an external corpus | `out/case-report.json` |
| | `progress` | Joins existing artifacts only; never rescans source | progress report; exits 0 when nothing exists yet |
| | `explain-errors` | Turns ArkTS errors into rule / location / fix anchors | list JSON (`--max` truncates only the human view) |
| | `docs-metrics` | Canonical metrics plus documentation number consistency | canonical JSON (`--case cases/ai-chat-repository --check README.md,README.zh-CN.md --json`) |
| | `ai-touch` | deterministic / agent / blocked line counts and AI call estimate | `<out>/ai-touch.json` + `ai-touch.md` |
| | `big-const` | Scans large array / object / string literals in `.ts` / `.ets`; scan only | report (`--json` / `--md` / `--out`) |
| | `corpus` | Deterministic sampling, filtering, dual-implementation diff | output at `--out` |
| | `tools` | Prints the bundled `tools-spec.json` verbatim (`--spec`); the DSH plugin and MCP server read it from here | stdout |
| | `mcp-server` | Thin MCP wrapper, JSON-RPC over stdio (newline-delimited) | stdio MCP server |

## 5. Exit codes and fail-closed semantics

`case` and `port` use four codes (`src/exit-codes.ts`, `EXIT_NOT_READY = 3`):

| rc | Meaning |
|---|---|
| 0 | every stage PASS / WARN; SKIP only for `optional` stages |
| 1 | at least one FAIL |
| 2 | usage or environment error — unknown case or stage, bad flag, misconfigured `APK2HAP_CODE_ROOT`; stderr carries the reason |
| 3 | no FAIL, but a non-optional stage SKIPPED for a missing prerequisite (refs / SDK / hvigor, unresolved placeholder) |

Stack judgement has its own set: 0 executable, 1 write failure, 2 undecidable or rejected
input, 5 external route, 6 nothing migratable. `3` is also each tool's local meaning
(`adapt-arkts` residue, `gen-golden` unstable output, `diff-gate` needs-review), not portable.

**rc is never the only criterion.** After a device `force-stop` the device-side
`uitest dumpLayout` still returns rc=0 with just an empty tree (~420 B), so `ui-check` judges
by content (>= 20 nodes, screenshot not all black) and exits 3 / `ENV_UNUSABLE`. A stack verdict
of 0 does not mean "nothing blocked": read `blockers` and `out/logs/stack/verdict.json`.
`progress` exits 0 with「无可 join 的产物（尚未开始）」when no artifacts exist — a legitimate
empty result, not success.

## 6. Gates and quality

| Command | Purpose |
|---|---|
| `npm test` | `node --test tests/` — behaviour suite; assertions are contracts, never edit them to go green |
| precommit | project-flow commit gate (4 steps: `git diff --cached --check`, decisions, task archive, description drift); `flow gate run precommit` in the repo root, definitions in the local-only `.agents/` ledger |
| `npm run selfcheck` | `scripts/self-check.mjs` — mutation self-check: 5 known fail-open classes must go red |
| `npm run float-contract` | `scripts/float-contract.mjs` — f64→f32 contract lint (Kotlin `Float` table vs product `.ts` / `.ets`) |
| `npm run tests-fast` | `scripts/tests-fast.mjs --run` — scope-selected tests for the inner loop; never counts as "verified" |
| `node scripts/pack-install-check.mjs` | install-form self-check: pack → temp prefix → (`--list` parity, `--help` rc=0, one real two-stage case, `build <sha>` on line two, no `out/` inside the installed package) |

### CI and verification scope

CI runs on GitHub-hosted runners only: `test` (Node 24.x / 26.x, `node --test 'tests/*.test.ts'`)
and `package` (pack → install into a temp prefix → non-empty second `--version` line →
`pack-install-check.mjs --no-case`). The device and UI paths (`device-test`, `ui-check`) and every
case that needs the upstream corpus or local `out/` artifacts are not in it: when their environment
gate is unmet they skip and the suite still exits 0, so "CI green" means only "the hosted-runner
subset is green". PRs must state what they did not cover (template in `docs/ci.md` §2.3); labels,
preinstalls, secrets, the fork-PR safety rule and the "env unusable → exit 3" CI policy are in
[`docs/ci.md`](https://github.com/Han-Haocheng/apk2hap-cli/blob/main/docs/ci.md) (repo-only; not shipped in the npm package).

## 7. Layout

| Path | Role |
|---|---|
| `bin/` | single dispatcher (`apk2hap <cmd>`, `--list`, `--help`, `--version`); unknown subcommand exits 2 |
| `cli/` | one file per CLI; flags, `--help`, exit codes and stdout JSON are the public contract |
| `src/` | implementation: adapters, arkts, build, closure, device, golden, inventory, orchestration, reporting |
| `rules/` | rule data (API mapping, UI patterns, migration routes) — read-only knowledge |
| `templates/` | project and language harness templates — read-only knowledge |
| `cases/` | reproduction fixtures: harness, golden / actual data, case scripts |
| `skills/` | fixed agent workflows (`skills/apk2hap/SKILL.md`) |
| `scripts/` | cross-CLI Node scripts: dist build, self-checks, case staging, scoped test selection |
| `tests/` | `node --test` suite with fixtures |


## 8. Docs and skills

- `skills/apk2hap/SKILL.md` (Chinese) and `SKILL.en.md` — the operating skill.
- `skills/apk2hap/references/`: `commands.md` (flags and recipes), `decision-rules.md` (gate
  thresholds, exit codes, mapping), `layers.md` (L1–L6 + X), `operations.md`, `slice-pipeline.md`.
- `docs/migration-routes.md` — migration route registry contract. Artifacts land in
  `out/` (gitignored); `dist/` is build output, never hand-edited.

## 9. Contributing and license

PRs welcome. Before opening one, run `flow gate run precommit` and `npm test` to green; do not ship
"known failures" or edit assertions / command / exit-code contracts to hide a regression. MIT, `Copyright (c) 2026 Han-Haocheng` — see `LICENSE`.

## 10. Disclaimer

Migration output needs human review: fidelity 100% covers only what the golden data exercises.
This tool automates verifiable steps, and does not replace DevEco Studio. Verified on Linux;
macOS and Windows are **untested** (`sign-hap`, `build-hap`, `device-test`, `ui-check` need
hvigor, SDK jars and `hdc`).
`ui-check --cold` is only half verified: its failure path is measured (exit 3, `cold.message`),
but the success path is unverified on a fresh instance (issue #10) — `--cold` only starts an
instance that already exists under the emulator's default instance root (`/opt/deveco-sdk/<name>`
here), and building one inside an agent sandbox is blocked. Constraints and the manual acceptance
sequence are in `skills/apk2hap/references/operations.md`.

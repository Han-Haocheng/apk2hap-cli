import { cpSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { findRefs } from "../_shared/external-paths.mjs";

const args = process.argv.slice(2);
const refsIdx = args.indexOf("--refs");
const refs = refsIdx >= 0 ? args[refsIdx + 1] : (process.env.ARKTS_PORT_CASE_REFS || findRefs(import.meta.dirname));
if (!refs) {
  console.error("prepare: 缺外部证据根：用 --refs <dir> 或设 ARKTS_PORT_CASE_REFS=<dir>（或把 legado-with-MD3 检出放在工作根下）");
  process.exit(2);
}
const caseDir = resolve(import.meta.dirname, ".");
const closure = resolve(refs, "b1/ai-task-manager/closure-min");

mkdirSync(closure, { recursive: true });
mkdirSync(resolve(caseDir, "src/store-only"), { recursive: true });
// 闭包保持干净：extract-closure 会把 --root 内 sibling case 的 stubs（它们也是 .kt）当成符号来源一并 include，
// 那些不是上游源码；清掉后闭包只剩 AiTaskManager.kt，stub 只经 --manual-extractions 的内联 content 生效
// （预置进闭包会被 gen-golden 判成与 --src 冲突 → fail-closed exit 2）。
rmSync(resolve(closure, "tools"), { recursive: true, force: true });
rmSync(resolve(closure, "stubs"), { recursive: true, force: true });
cpSync(resolve(caseDir, "harness/Main.kt"), resolve(closure, "Main.kt"));
writeFileSync(
  resolve(caseDir, "src/store-only/aiTaskManager.ts"),
  readFileSync(resolve(caseDir, "src/aiTaskManager.ts"), "utf8"),
);
console.log(JSON.stringify({ ok: true, closure, harness: "Main.kt", stubsInClosure: false, storeOnly: true }));

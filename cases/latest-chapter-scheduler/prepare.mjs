import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
const closure = resolve(refs, "b1/latest-chapter-scheduler/closure-min");

mkdirSync(closure, { recursive: true });
mkdirSync(resolve(caseDir, "src/store-only"), { recursive: true });
// 闭包必须干净：stub 只经 --manual-extractions 内联 content 生效（预置进闭包会被 gen-golden 判冲突 exit 2）
rmSync(resolve(closure, "stubs"), { recursive: true, force: true });
// 工具仓库已成为工作区实体副本（不再是符号链接）：extract-closure 以仓库根为 --root 时，
// 会把 tools/arkts-port/cases/<别案>/stubs/*.kt 当成项目源码一起带进闭包，这里清掉。
rmSync(resolve(closure, "tools"), { recursive: true, force: true });
rmSync(resolve(closure, "cases"), { recursive: true, force: true });
cpSync(resolve(caseDir, "harness/Main.kt"), resolve(closure, "Main.kt"));
writeFileSync(
  resolve(caseDir, "src/store-only/store.ts"),
  readFileSync(resolve(caseDir, "src/store.ts"), "utf8"),
);
console.log(JSON.stringify({
  ok: true, closure, harness: "Main.kt", stubsInClosure: false, foreignStubRemoved: true, storeOnly: true,
}));

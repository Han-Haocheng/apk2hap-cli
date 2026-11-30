import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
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
const closure = resolve(refs, "b2/http-tts-synthesis-limiter/closure-min");
const stubPath = resolve(caseDir, "stubs/kotlinx_coroutines_flow.kt");
const manualPath = resolve(caseDir, "manual-extractions.json");

mkdirSync(closure, { recursive: true });
mkdirSync(resolve(caseDir, "src/store-only"), { recursive: true });
// 闭包里若混入工具自己的 tools/ 目录（case stub），编译会撞重复声明
rmSync(resolve(closure, "tools"), { recursive: true, force: true });
// 闭包保持干净：stub 只经 --manual-extractions 内联 content 落到 .src-manual（预置进闭包会 exit 2）
rmSync(resolve(closure, "stubs"), { recursive: true, force: true });
cpSync(resolve(caseDir, "harness/Main.kt"), resolve(closure, "Main.kt"));
const manifest = JSON.parse(readFileSync(manualPath, "utf8"));
const inline = String(manifest.stubs[0].content);
const stubText = readFileSync(stubPath, "utf8");
if (inline !== stubText) {
  console.error(JSON.stringify({ ok: false, reason: "stub 与 manual-extractions 内联 content 不一致" }));
  process.exit(1);
}
if (existsSync(resolve(caseDir, "src/store.ts"))) {
  writeFileSync(resolve(caseDir, "src/store-only/store.ts"), readFileSync(resolve(caseDir, "src/store.ts"), "utf8"));
}
console.log(JSON.stringify({ ok: true, closure, harness: "Main.kt", stubsInClosure: false, storeOnly: true }));

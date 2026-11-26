import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const refsIdx = args.indexOf("--refs");
const refs = refsIdx >= 0 ? args[refsIdx + 1] : (process.env.ARKTS_PORT_CASE_REFS ?? "/mnt/d/Project/legado-with-MD3/.refs");
const caseDir = resolve(import.meta.dirname, ".");
const closure = resolve(refs, "b2/whole-book-page-coordinator/closure-min");

mkdirSync(closure, { recursive: true });
mkdirSync(resolve(caseDir, "src/store-only"), { recursive: true });
// 闭包保持干净：stub 只经 --manual-extractions 内联 content 落到 .src-manual（预置进闭包会被判冲突）
rmSync(resolve(closure, "stubs"), { recursive: true, force: true });
cpSync(resolve(caseDir, "harness/Main.kt"), resolve(closure, "Main.kt"));
const storeSource = resolve(caseDir, "src/wholeBookPageCoordinator.ts");
if (existsSync(storeSource)) {
  writeFileSync(resolve(caseDir, "src/store-only/wholeBookPageCoordinator.ts"), readFileSync(storeSource, "utf8"));
}
console.log(JSON.stringify({ ok: true, closure, harness: "Main.kt", stubsInClosure: false, storeOnly: true }));

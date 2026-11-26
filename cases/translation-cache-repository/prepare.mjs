import { cpSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const refsIdx = args.indexOf("--refs");
const refs = refsIdx >= 0 ? args[refsIdx + 1] : (process.env.ARKTS_PORT_CASE_REFS ?? "/mnt/d/Project/legado-with-MD3/.refs");
const caseDir = resolve(import.meta.dirname, ".");
const closure = resolve(refs, "b2/translation-cache-repository/closure-min");

if (!existsSync(closure)) {
  console.error("closure 缺失：" + closure + "（先跑 extract-closure --minimal-closure）");
  process.exit(2);
}
mkdirSync(resolve(caseDir, "src/store-only"), { recursive: true });
// 闭包保持干净：stub 只经 --manual-extractions 内联 content 落到 .src-manual
rmSync(resolve(closure, "stubs"), { recursive: true, force: true });
cpSync(resolve(caseDir, "harness/Main.kt"), resolve(closure, "Main.kt"));
const srcTs = resolve(caseDir, "src/translationCacheRepository.ts");
let storeOnly = false;
if (existsSync(srcTs)) {
  writeFileSync(resolve(caseDir, "src/store-only/translationCacheRepository.ts"), readFileSync(srcTs, "utf8"));
  storeOnly = true;
} else {
  console.log(JSON.stringify({ ok: true, warn: "src/translationCacheRepository.ts 尚未落盘；store-only 暂不可用" }));
}
console.log(JSON.stringify({ ok: true, closure, harness: "Main.kt", stubsInClosure: false, storeOnly }));

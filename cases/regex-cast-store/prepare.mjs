import { cpSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const refsIdx = args.indexOf("--refs");
const refs = refsIdx >= 0 ? args[refsIdx + 1] : (process.env.ARKTS_PORT_CASE_REFS ?? "/mnt/d/Project/legado-with-MD3/.refs");
const caseDir = resolve(import.meta.dirname, ".");
const closure = resolve(refs, "s1/closure-min");

mkdirSync(closure, { recursive: true });
mkdirSync(resolve(caseDir, "src/store-only"), { recursive: true });

// 闭包必须保持干净：stub 只经 --manual-extractions 的内联 content 落到 .src-manual，
// 留在闭包里会被 gen-golden 判成「与真实源码冲突」而 fail-closed（实测 exit 2）。
rmSync(resolve(closure, "stubs"), { recursive: true, force: true });
cpSync(resolve(caseDir, "harness/Main.kt"), resolve(closure, "Main.kt"));
writeFileSync(
  resolve(caseDir, "src/store-only/regexCastRuleStore.ts"),
  readFileSync(resolve(caseDir, "src/regexCastRuleStore.ts"), "utf8"),
);
console.log(JSON.stringify({ ok: true, closure, harness: "Main.kt", stubsInClosure: false, storeOnly: true }));

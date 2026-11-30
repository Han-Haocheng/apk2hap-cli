import { cpSync, mkdirSync, readFileSync, rmSync } from "node:fs";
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
const closure = resolve(refs, "b2/rule-big-data-help/closure-min");

mkdirSync(closure, { recursive: true });
mkdirSync(resolve(caseDir, "src/store-only"), { recursive: true });

// 闭包保持干净：stub 只经 --manual-extractions 内联 content 落到 .src-manual，
// 预置进闭包会被 gen-golden 判冲突（exit 2）——这里显式清掉任何残留。
// 注意：本 case 用 --root <repo>/app 缩根抽取，closure 内本就没有 tools/ 路径，3b 无需删文件。
rmSync(resolve(closure, "stubs"), { recursive: true, force: true });
cpSync(resolve(caseDir, "harness/Main.kt"), resolve(closure, "Main.kt"));

// store-only：adapt-arkts 的输入只含 store（不含 replay 的 node:crypto / console.log）
cpSync(resolve(caseDir, "src/store.ts"), resolve(caseDir, "src/store-only/store.ts"));

// 防漂移：stubs/*.kt 是给人看的镜像，manual-extractions.json 的内联 content 才是真源。
const manual = JSON.parse(readFileSync(resolve(caseDir, "manual-extractions.json"), "utf8"));
const mismatches = [];
for (const stub of manual.stubs) {
  const mirror = resolve(caseDir, stub.path);
  let text = "";
  try {
    text = readFileSync(mirror, "utf8");
  } catch (error) {
    mismatches.push(stub.path + ": mirror missing");
    continue;
  }
  if (text !== stub.content) mismatches.push(stub.path + ": mirror != inline content");
}
if (mismatches.length > 0) {
  console.error("stub 镜像与 manual-extractions.json 内联内容不一致：" + mismatches.join("; "));
  process.exit(1);
}

console.log(JSON.stringify({
  ok: true,
  closure,
  harness: "Main.kt",
  stubsInClosure: false,
  stubCount: manual.stubs.length,
  storeOnly: true,
}));

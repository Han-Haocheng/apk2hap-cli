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
const caseDir = resolve(import.meta.dirname ?? ".", ".");
const closure = resolve(refs, "b1/coroutine/closure-min");

// 步 3b 去污染：闭包内不得残留工具自身的 case stub（tools/…），否则 kotlinc 重复声明
rmSync(resolve(closure, "tools"), { recursive: true, force: true });

// 闭包保持干净：stub 只经 --manual-extractions 的 content 落到 <out>/.src-manual
rmSync(resolve(closure, "stubs"), { recursive: true, force: true });
rmSync(resolve(closure, "Main.kt"), { force: true });
mkdirSync(closure, { recursive: true });
cpSync(resolve(caseDir, "harness/Main.kt"), resolve(closure, "Main.kt"));

// manual-extractions 由 stubs/ 单一来源生成（content 内联，不写进闭包）
const stubSources = [
  { symbol: "kotlinx.coroutines", file: "stubs/kotlinx_coroutines.kt", path: "stubs/kotlinx_coroutines.kt" },
  { symbol: "kotlinx.coroutines.sync.Semaphore", file: "stubs/kotlinx_coroutines_sync.kt", path: "stubs/kotlinx_coroutines_sync.kt" },
  { symbol: "io.legado.app.utils.printOnDebug", file: "stubs/logutils_print_on_debug.kt", path: "stubs/logutils_print_on_debug.kt" }
];
const stubs = stubSources.map((item) => ({
  symbol: item.symbol,
  path: item.path,
  content: readFileSync(resolve(caseDir, item.file), "utf8")
}));
const manualExtractions = {
  version: 1,
  boundarySymbols: [
    "kotlinx.coroutines.CoroutineScope",
    "kotlinx.coroutines.Job",
    "kotlinx.coroutines.launch",
    "kotlinx.coroutines.withContext",
    "kotlinx.coroutines.withTimeout",
    "kotlinx.coroutines.Dispatchers",
    "kotlinx.coroutines.sync.Semaphore",
    "io.legado.app.utils.printOnDebug"
  ],
  stubs
};
writeFileSync(resolve(caseDir, "manual-extractions.json"), JSON.stringify(manualExtractions, null, 2) + "\n");

mkdirSync(resolve(caseDir, "src/store-only"), { recursive: true });
cpSync(resolve(caseDir, "src/coroutine.ts"), resolve(caseDir, "src/store-only/coroutine.ts"));

console.log(JSON.stringify({
  ok: true,
  closure,
  harness: "Main.kt",
  stubsInClosure: false,
  manualExtractions: "manual-extractions.json",
  storeOnly: "src/store-only/coroutine.ts"
}));

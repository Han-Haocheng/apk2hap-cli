import {
  CastSyntax,
  Context,
  DEFAULT_MARK_END,
  DEFAULT_MARK_START,
  DEFAULT_POOL_END,
  DEFAULT_POOL_START,
  KEY_MARK_END,
  KEY_MARK_START,
  MODE_PRIVATE,
  castSyntaxHolder,
  config,
  current,
  defaultConfig,
  globalContext,
  Koin,
  preview,
  save,
  validate,
  type Config,
  type SharedPreferencesLike,
} from "./castSyntaxStore.ts";

const scenarios: { scenario: string; pages: { text: string }[] }[] = [];
function push(name: string, rows: string[]): void {
  scenarios.push({ scenario: name, pages: rows.map((text) => ({ text })) });
}

function text(value: string | null | undefined): string {
  return value === null || value === undefined ? "null" : value;
}

const ctx = new Context();
globalContext.install(new Koin().declare("android.content.Context", ctx));

function prefsOf(context: Context): SharedPreferencesLike {
  return context.getSharedPreferences("cast_prefs", MODE_PRIVATE);
}

function cfg(markStart: string, markEnd: string, poolStart: string, poolEnd: string): Config {
  return { markStart: markStart, markEnd: markEnd, poolStart: poolStart, poolEnd: poolEnd };
}

function withMarkStart(markStart: string): Config {
  const base = defaultConfig();
  return cfg(markStart, base.markEnd, base.poolStart, base.poolEnd);
}

function withPoolStart(poolStart: string): Config {
  const base = defaultConfig();
  return cfg(base.markStart, base.markEnd, poolStart, base.poolEnd);
}

function withPoolEnd(poolEnd: string): Config {
  const base = defaultConfig();
  return cfg(base.markStart, base.markEnd, base.poolStart, poolEnd);
}

function sortedKeys(context: Context): string {
  return Array.from(prefsOf(context).getAll().keys()).sort().join(",");
}

function main(): void {
  // s1
  const first = current();
  push("s1_defaults", [
    "mark=" + first.markStart + "|" + first.markEnd + "|pool=" + first.poolStart + "|" + first.poolEnd +
      "|holderSame=" + String(castSyntaxHolder.current === first) + "|prefsCount=" + String(ctx.prefsCount()),
  ]);

  // s2
  const c2 = config();
  push("s2_config", ["config=" + c2.markStart + c2.markEnd + c2.poolStart + c2.poolEnd]);

  // s3
  prefsOf(ctx).edit().putString(KEY_MARK_START, "[[").putString(KEY_MARK_END, "]]").apply();
  const afterDirectWrite = current();
  const saveResult = save(cfg("[[", "]]", "{{", "}}"));
  const afterSave = current();
  push("s3_cache_and_save", [
    "afterDirectMark=" + afterDirectWrite.markStart + "|save=" + saveResult +
      "|afterSave=" + afterSave.markStart + afterSave.markEnd + afterSave.poolStart + afterSave.poolEnd +
      "|holderPushed=" + String(castSyntaxHolder.current.markStart === "[["),
  ]);

  // s4
  push("s4_validate", [
    "empty=" + validate(withMarkStart(" ")) +
      "|tooLong=" + validate(withMarkStart("[[[[[")) +
      "|dupPool=" + validate(withPoolStart(DEFAULT_MARK_START)) +
      "|dupPair=" + validate(withPoolEnd(DEFAULT_MARK_START)) +
      "|ok=" + validate(defaultConfig()),
  ]);

  // s5
  push("s5_preview", [
    "default=" + preview(defaultConfig()) +
      "|custom=" + preview(cfg("【", "】", "(", ")")),
  ]);

  // s6
  const syntax = current();
  const marker = syntax.markerText("张三", "男青年");
  const altMarker = syntax.markerText("李四", "");
  const parsed = syntax.parse(marker === null ? "" : marker);
  const parsedAlt = new CastSyntax(DEFAULT_MARK_START, DEFAULT_MARK_END, DEFAULT_POOL_START, DEFAULT_POOL_END).parse("<<王五.男青年>>");
  push("s6_mark_and_parse", [
    "marker=" + text(marker) + "|altMarker=" + text(altMarker) +
      "|parsed=" + text(parsed === null ? null : parsed[0]) + "/" + text(parsed === null ? null : parsed[1]) +
      "|parsedAlt=" + text(parsedAlt === null ? null : parsedAlt[0]) + "/" + text(parsedAlt === null ? null : parsedAlt[1]) +
      "|invalidName=" + text(syntax.markerText("张三\"", "池")),
  ]);

  // s7
  const beforeKeys = sortedKeys(ctx);
  const rejected = save(withMarkStart("[[[[["));
  const afterKeys = sortedKeys(ctx);
  push("s7_save_rejected", [
    "result=" + rejected + "|keysSame=" + String(beforeKeys === afterKeys) + "|keys=" + afterKeys,
  ]);

  // s8
  const accepted = save(cfg("「", "」", "〔", "〕"));
  const reloaded = current();
  const parsedNew = reloaded.parse("「赵六〔老年〕」");
  push("s8_save_accepted", [
    "result=" + accepted + "|current=" + reloaded.markStart + reloaded.markEnd + reloaded.poolStart + reloaded.poolEnd +
      "|holder=" + castSyntaxHolder.current.markStart +
      "|parsedNew=" + text(parsedNew === null ? null : parsedNew[0]) + "/" + text(parsedNew === null ? null : parsedNew[1]),
  ]);

  // s9
  const ctx2 = new Context();
  globalContext.install(new Koin().declare("android.content.Context", ctx2));
  const cachedStill = current();
  push("s9_new_context_cache", [
    "mark=" + cachedStill.markStart + "|newCtxPrefs=" + String(prefsOf(ctx2).getAll().size),
  ]);

  process.stdout.write(JSON.stringify(scenarios));
}

main();

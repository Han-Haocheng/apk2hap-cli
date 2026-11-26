// 由 CastSyntaxStore.kt + CastSyntax.kt 逐分支转写；android.content / koin 为边界替身的同形镜像

export const DEFAULT_MARK_START = "<<";
export const DEFAULT_MARK_END = ">>";
export const DEFAULT_POOL_START = "（";
export const DEFAULT_POOL_END = "）";
export const ALT_SEPARATORS = ".,、";
export const MAX_SYMBOL_CHARS = 4;
export const MAX_NAME_CHARS = 24;
export const MAX_POOL_CHARS = 12;

function escapeRegex(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i = i + 1) {
    const c = value.charAt(i);
    if ("\\^$.*+?()[]{}|/".indexOf(c) >= 0) out = out + "\\";
    out = out + c;
  }
  return out;
}

function escapeForCharacterClass(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i = i + 1) {
    const c = value.charAt(i);
    if ("\\]^-[" .indexOf(c) >= 0) out = out + "\\";
    out = out + c;
  }
  return out;
}

function takeChars(value: string, limit: number): string {
  return value.length > limit ? value.substring(0, limit) : value;
}

export class CastSyntax {
  readonly markStart: string;
  readonly markEnd: string;
  readonly poolStart: string;
  readonly poolEnd: string;
  private readonly forbidden: string;
  private readonly markerRegex: RegExp;
  private readonly nameRegex: RegExp;

  constructor(
    markStart = DEFAULT_MARK_START,
    markEnd = DEFAULT_MARK_END,
    poolStart = DEFAULT_POOL_START,
    poolEnd = DEFAULT_POOL_END,
  ) {
    this.markStart = markStart;
    this.markEnd = markEnd;
    this.poolStart = poolStart;
    this.poolEnd = poolEnd;

    const parts: string[] = [];
    for (const group of [markStart, markEnd, poolStart, poolEnd, ALT_SEPARATORS]) {
      for (let i = 0; i < group.length; i = i + 1) parts.push(group.charAt(i));
    }
    for (const extra of ["“", "”", "‘", "’", "「", "」", "『", "』", "\"", "'", "\n", "&", "｜", "|", "，"]) {
      parts.push(extra);
    }
    const escaped: string[] = [];
    for (const part of parts) {
      const converted = escapeForCharacterClass(part);
      if (escaped.indexOf(converted) < 0) escaped.push(converted);
    }
    this.forbidden = escaped.join("");

    const poolAltClass = "[" + ALT_SEPARATORS + "]";
    const pattern =
      escapeRegex(markStart) + "([^" + this.forbidden + "]{1,24})" +
      "(?:" + escapeRegex(poolStart) + "([^" + this.forbidden + "]{1,12})" + escapeRegex(poolEnd) +
      "|" + poolAltClass + "([^" + this.forbidden + "]{1,12}))?" + escapeRegex(markEnd);
    this.markerRegex = new RegExp(pattern);
    this.nameRegex = new RegExp("^[^" + this.forbidden + "]{1,24}$");
  }

  isValidName(name: string): boolean {
    const trimmed = name.trim();
    const match = this.nameRegex.exec(trimmed);
    return match !== null && match[0] === trimmed;
  }

  markerText(characterName: string, voicePoolLabel: string): string | null {
    const name = takeChars(characterName.trim(), MAX_NAME_CHARS);
    if (!this.isValidName(name)) return null;
    const pool = takeChars(voicePoolLabel.trim(), MAX_POOL_CHARS);
    if (pool.length === 0) return this.markStart + name + this.markEnd;
    return this.markStart + name + this.poolStart + pool + this.poolEnd + this.markEnd;
  }

  labelOf(characterName: string, voicePoolLabel: string): string {
    const name = takeChars(characterName.trim(), MAX_NAME_CHARS);
    const pool = takeChars(voicePoolLabel.trim(), MAX_POOL_CHARS);
    if (pool.length === 0) return name;
    return name + this.poolStart + pool + this.poolEnd;
  }

  parse(text: string): [string, string] | null {
    const match = this.markerRegex.exec(text.trim());
    if (match === null) return null;
    const name = match[1].trim();
    let pool = match[2] === undefined ? "" : match[2];
    if (pool.trim().length === 0) pool = match[3] === undefined ? "" : match[3];
    pool = pool.trim();
    if (name.length === 0) return null;
    return [name, pool];
  }
}

export class CastSyntaxHolderLike {
  current: CastSyntax = new CastSyntax();
}

export const castSyntaxHolder: CastSyntaxHolderLike = new CastSyntaxHolderLike();

// ---------- android.content 替身 ----------
export interface SharedPreferencesLike {
  getString(key: string, defValue: string | null): string | null;
  getAll(): Map<string, string | null>;
  edit(): SharedPreferencesEditorLike;
}

export interface SharedPreferencesEditorLike {
  putString(key: string, value: string | null): SharedPreferencesEditorLike;
  apply(): void;
  commit(): boolean;
}

export class MemorySharedPreferences implements SharedPreferencesLike {
  private readonly values: Map<string, string | null> = new Map<string, string | null>();

  getString(key: string, defValue: string | null): string | null {
    const found = this.values.get(key);
    return found === undefined ? defValue : found;
  }

  getAll(): Map<string, string | null> {
    const copy: Map<string, string | null> = new Map<string, string | null>();
    for (const entry of this.values.entries()) copy.set(entry[0], entry[1]);
    return copy;
  }

  edit(): SharedPreferencesEditorLike {
    return new MemoryEditor(this, this.values);
  }
}

class MemoryEditor implements SharedPreferencesEditorLike {
  private readonly owner: MemorySharedPreferences;
  private readonly values: Map<string, string | null>;
  private readonly ops: [string, string | null][] = [];

  constructor(owner: MemorySharedPreferences, values: Map<string, string | null>) {
    this.owner = owner;
    this.values = values;
  }

  putString(key: string, value: string | null): SharedPreferencesEditorLike {
    this.ops.push([key, value]);
    return this;
  }

  apply(): void {
    for (const op of this.ops) this.values.set(op[0], op[1]);
  }

  commit(): boolean {
    this.apply();
    return true;
  }
}

export const MODE_PRIVATE = 0;

export class Context {
  private readonly prefsByName: Map<string, MemorySharedPreferences> = new Map<string, MemorySharedPreferences>();

  getSharedPreferences(name: string, mode: number): SharedPreferencesLike {
    const existing = this.prefsByName.get(name);
    if (existing !== undefined) return existing;
    const created = new MemorySharedPreferences();
    this.prefsByName.set(name, created);
    return created;
  }

  prefsCount(): number {
    return this.prefsByName.size;
  }
}

// ---------- org.koin 替身 ----------
export class Koin {
  private readonly registry: Map<string, object> = new Map<string, object>();

  declare(key: string, instance: object): Koin {
    this.registry.set(key, instance);
    return this;
  }

  get(key: string): object {
    const found = this.registry.get(key);
    if (found === undefined) throw new Error("koin stub: no definition for " + key);
    return found;
  }

  size(): number {
    return this.registry.size;
  }
}

export class GlobalContextLike {
  private installed: Koin = new Koin();

  get(): Koin {
    return this.installed;
  }

  install(koin: Koin): void {
    this.installed = koin;
  }

  reset(): void {
    this.installed = new Koin();
  }
}

export const globalContext: GlobalContextLike = new GlobalContextLike();

// ---------- CastSyntaxStore 转写 ----------
export const PREFS_NAME = "cast_prefs";
export const KEY_MARK_START = "castMarkStart";
export const KEY_MARK_END = "castMarkEnd";
export const KEY_POOL_START = "castPoolStart";
export const KEY_POOL_END = "castPoolEnd";

export type ValidationErrorType = "NONE" | "EMPTY" | "TOO_LONG" | "DUPLICATED";

export interface Config {
  markStart: string;
  markEnd: string;
  poolStart: string;
  poolEnd: string;
}

export function defaultConfig(): Config {
  return {
    markStart: DEFAULT_MARK_START,
    markEnd: DEFAULT_MARK_END,
    poolStart: DEFAULT_POOL_START,
    poolEnd: DEFAULT_POOL_END,
  };
}

let cached: CastSyntax | null = null;

function prefs(): SharedPreferencesLike {
  const context = globalContext.get().get("android.content.Context") as Context;
  return context.getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
}

export function current(): CastSyntax {
  if (cached !== null) return cached;
  const p = prefs();
  const syntax = new CastSyntax(
    p.getString(KEY_MARK_START, DEFAULT_MARK_START) ?? DEFAULT_MARK_START,
    p.getString(KEY_MARK_END, DEFAULT_MARK_END) ?? DEFAULT_MARK_END,
    p.getString(KEY_POOL_START, DEFAULT_POOL_START) ?? DEFAULT_POOL_START,
    p.getString(KEY_POOL_END, DEFAULT_POOL_END) ?? DEFAULT_POOL_END,
  );
  cached = syntax;
  castSyntaxHolder.current = syntax;
  return syntax;
}

export function config(): Config {
  const it = current();
  return { markStart: it.markStart, markEnd: it.markEnd, poolStart: it.poolStart, poolEnd: it.poolEnd };
}

export function preview(cfg: Config): string {
  const marker = new CastSyntax(cfg.markStart, cfg.markEnd, cfg.poolStart, cfg.poolEnd).markerText("张三", "男青年");
  return marker === null ? "" : marker;
}

export function validate(cfg: Config): ValidationErrorType {
  const values: string[] = [cfg.markStart, cfg.markEnd, cfg.poolStart, cfg.poolEnd];
  if (values.some((value: string): boolean => value.trim().length === 0)) return "EMPTY";
  if (values.some((value: string): boolean => value.length > MAX_SYMBOL_CHARS)) return "TOO_LONG";
  if (
    cfg.poolStart === cfg.markStart || cfg.poolStart === cfg.markEnd ||
    cfg.poolEnd === cfg.markStart || cfg.poolEnd === cfg.markEnd
  ) {
    return "DUPLICATED";
  }
  const distinct: string[] = [];
  for (const value of values) {
    if (distinct.indexOf(value) < 0) distinct.push(value);
  }
  if (distinct.length < values.length) return "DUPLICATED";
  return "NONE";
}

export function save(cfg: Config): ValidationErrorType {
  const error = validate(cfg);
  if (error !== "NONE") return error;
  prefs().edit()
    .putString(KEY_MARK_START, cfg.markStart)
    .putString(KEY_MARK_END, cfg.markEnd)
    .putString(KEY_POOL_START, cfg.poolStart)
    .putString(KEY_POOL_END, cfg.poolEnd)
    .apply();
  cached = null;
  current();
  return "NONE";
}

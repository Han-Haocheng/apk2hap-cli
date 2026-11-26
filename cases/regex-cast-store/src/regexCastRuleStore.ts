export type Rule = {
  id: number; name: string; pattern: string; useRegex: boolean;
  poolKind: string; poolId: string; itemId: string; voiceEffect: string;
  groupId: string; order: number; enabled: boolean;
};

export type Group = {
  id: string; name: string; parentId: string; order: number; enabled: boolean;
};

export type GroupRow = {
  id: string; name: string; parentId: string; path: string;
  depth: number; order: number; enabled: boolean; usable: boolean;
};

export type Member = { enabled: boolean; trackId: string; voiceId: string };
export type Track = { id: string; path: string; enabled: boolean };
export type Voice = { id: string; displayName: string };

export type Db = {
  rules: Rule[];
  groups: Group[];
  voicePools: { id: string; name: string }[];
  bgmPools: { id: string; name: string }[];
  voiceMembers: { poolId: string; member: Member }[];
  bgmMembers: { poolId: string; member: Member }[];
  voices: Voice[];
  tracks: Track[];
  books: { name: string; origin: string }[];
  seq: number;
};

const SEP = "/";

export function listGroups(db: Db): GroupRow[] {
  const ids = new Set(db.groups.map((g) => g.id));
  const byParent = new Map<string, Group[]>();
  for (const g of db.groups) {
    const key = ids.has(g.parentId) ? g.parentId : "";
    const list = byParent.get(key) ?? [];
    list.push(g);
    byParent.set(key, list);
  }
  for (const list of byParent.values()) {
    list.sort((a, b) => (a.order - b.order) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }
  const rows: GroupRow[] = [];
  const walk = (g: Group, depth: number, parentPath: string, parentUsable: boolean): void => {
    const path = parentPath.length === 0 ? g.name : parentPath + SEP + g.name;
    const usable = parentUsable && g.enabled;
    rows.push({ id: g.id, name: g.name, parentId: g.parentId, path, depth, order: g.order, enabled: g.enabled, usable });
    for (const child of byParent.get(g.id) ?? []) walk(child, depth + 1, path, usable);
  };
  for (const root of byParent.get("") ?? []) walk(root, 0, "", true);
  return rows;
}

export function createGroup(db: Db, name: string, parentId: string): string | null {
  const trimmed = name.trim();
  if (trimmed.length === 0) return null;
  const existing = db.groups.find((g) => g.parentId === parentId && g.name === trimmed);
  if (existing !== undefined) return existing.id;
  db.seq += 1;
  const id = "g" + String(db.seq);
  db.groups.push({ id, name: trimmed, parentId, order: 0, enabled: true });
  return id;
}

export function renameGroup(db: Db, id: string, name: string): boolean {
  const group = db.groups.find((g) => g.id === id);
  if (group === undefined) return false;
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed === group.name) return false;
  const clash = db.groups.find((g) => g.parentId === group.parentId && g.name === trimmed);
  if (clash !== undefined) return false;
  group.name = trimmed;
  return true;
}

function isDescendant(db: Db, candidateId: string, ancestorId: string): boolean {
  let cursor: string | null = candidateId;
  let guard = 0;
  while (cursor !== null && cursor.length > 0 && guard < 32) {
    guard += 1;
    if (cursor === ancestorId) return true;
    const g = db.groups.find((item) => item.id === cursor);
    cursor = g === undefined ? null : g.parentId;
  }
  return false;
}

export function moveGroupToParent(db: Db, id: string, parentId: string): boolean {
  const group = db.groups.find((g) => g.id === id);
  if (group === undefined) return false;
  if (id === parentId) return false;
  if (isDescendant(db, parentId, id)) return false;
  group.parentId = parentId;
  return true;
}

export function setGroupEnabled(db: Db, id: string, enabled: boolean): void {
  const group = db.groups.find((g) => g.id === id);
  if (group !== undefined) group.enabled = enabled;
}

export function deleteGroup(db: Db, id: string): void {
  const group = db.groups.find((g) => g.id === id);
  if (group === undefined) return;
  const parent = group.parentId;
  for (const rule of db.rules) if (rule.groupId === id) rule.groupId = parent;
  for (const child of db.groups) if (child.parentId === id) child.parentId = parent;
  db.groups = db.groups.filter((g) => g.id !== id);
}

function disabledGroupIds(db: Db): Set<string> {
  const rows = listGroups(db);
  const blocked = new Set<string>();
  for (const row of rows) if (!row.usable) blocked.add(row.id);
  return blocked;
}

export function names(db: Db): [Map<string, string>, Map<string, string>] {
  const pools = new Map<string, string>();
  for (const p of db.voicePools) pools.set(p.id, p.name);
  for (const p of db.bgmPools) pools.set(p.id, p.name);
  const items = new Map<string, string>();
  for (const v of db.voices) items.set(v.id, v.displayName);
  for (const p of db.bgmPools) items.set(p.id, p.name);
  return [pools, items];
}

export function hasRulesFor(db: Db, bookName: string): boolean {
  const book = db.books.find((b) => b.name === bookName);
  if (book === undefined) return false;
  return enabledRules(db).length > 0;
}

function enabledRules(db: Db): Rule[] {
  return db.rules.filter((r) => r.enabled).slice().sort((a, b) => a.order - b.order);
}

export function compilePattern(pattern: string, useRegex: boolean): RegExp | null {
  if (pattern.trim().length === 0) return null;
  const source = useRegex ? pattern : pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (source.length === 0) return null;
  return new RegExp(source);
}

function resolveVoice(db: Db, rule: Rule, rnd: () => number): string | null {
  if (rule.itemId.trim().length > 0) return rule.itemId;
  const candidates = db.voiceMembers
    .filter((m) => m.poolId === rule.poolId && m.member.enabled)
    .map((m) => m.member.voiceId);
  if (candidates.length === 0) return null;
  return candidates[Math.floor(rnd() * candidates.length)];
}

function resolveTrack(db: Db, rule: Rule, rnd: () => number): string | null {
  const candidates: Track[] = [];
  if (rule.itemId.trim().length > 0) {
    const track = db.tracks.find((t) => t.id === rule.itemId);
    if (track !== undefined) candidates.push(track);
  } else {
    for (const m of db.bgmMembers) {
      if (m.poolId !== rule.poolId || !m.member.enabled) continue;
      const track = db.tracks.find((t) => t.id === m.member.trackId);
      if (track !== undefined) candidates.push(track);
    }
  }
  const usable = candidates.filter((t) => t.enabled && t.path.trim().length > 0);
  if (usable.length === 0) return null;
  return usable[Math.floor(rnd() * usable.length)].path;
}

export type Effect = { label: string; pattern: RegExp; voiceId: string | null; soundPath: string | null; voiceEffect: string };

export function effectsFor(db: Db, bookName: string, rnd: () => number): Effect[] {
  const rules = enabledRules(db);
  if (rules.length === 0) return [];
  const disabled = disabledGroupIds(db);
  const out: Effect[] = [];
  for (const rule of rules) {
    if (rule.groupId.length > 0 && disabled.has(rule.groupId)) continue;
    const pattern = compilePattern(rule.pattern, rule.useRegex);
    if (pattern === null) continue;
    if (rule.poolKind === "bgm") {
      const path = resolveTrack(db, rule, rnd);
      if (path === null) continue;
      out.push({ label: rule.name, pattern, voiceId: null, soundPath: path, voiceEffect: "" });
    } else {
      const voice = resolveVoice(db, rule, rnd);
      if (voice === null) continue;
      out.push({ label: rule.name, pattern, voiceId: voice, soundPath: null, voiceEffect: rule.voiceEffect });
    }
  }
  return out;
}

import {
  createGroup, deleteGroup, effectsFor, hasRulesFor, listGroups,
  moveGroupToParent, names, renameGroup, type Db, type Group, type Rule,
} from "./regexCastRuleStore.ts";

const scenarios: { scenario: string; pages: { text: string }[] }[] = [];
function push(name: string, rows: string[]): void {
  scenarios.push({ scenario: name, pages: rows.map((text) => ({ text })) });
}

const db: Db = {
  rules: [], groups: [],
  voicePools: [], bgmPools: [],
  voiceMembers: [], bgmMembers: [],
  voices: [], tracks: [], books: [], seq: 5,
};

// s1 分组树拉平：根 + 子 + 孙
const groups: Group[] = [
  { id: "g1", name: "根", parentId: "", order: 0, enabled: true },
  { id: "g2", name: "子", parentId: "g1", order: 0, enabled: false },
  { id: "g3", name: "孙", parentId: "g2", order: 0, enabled: true },
];
db.groups.push(...groups);
push("s1_groups", listGroups(db).map((r) => r.id + "|" + r.path + "|" + String(r.depth) + "|" + String(r.usable)));

// s2 孤儿组按根层
db.groups.push({ id: "g4", name: "孤儿", parentId: "missing", order: 0, enabled: true });
const orphan = listGroups(db).find((r) => r.id === "g4");
push("s2_orphan", [orphan === undefined ? "missing" : orphan.path + "|" + String(orphan.depth) + "|" + String(orphan.usable)]);

// s3 createGroup：trim + 去重
const a = createGroup(db, "  新组  ", "");
const b = createGroup(db, "新组", "");
push("s3_create_group", [String(a !== null) + "|" + String(a === b)]);

// s4 renameGroup：同级重名拒绝
db.groups.push({ id: "g5", name: "重名", parentId: "g2", order: 1, enabled: true });
push("s4_rename_duplicate", [String(renameGroup(db, "g3", "重名"))]);

// s5 moveGroupToParent：成环拒绝
push("s5_move_cycle", [String(moveGroupToParent(db, "g2", "g3"))]);

// s6 deleteGroup：规则与子组回落到父级
const r1: Rule = { id: 1, name: "r1", pattern: "爆炸", useRegex: true, poolKind: "role", poolId: "", itemId: "", voiceEffect: "", groupId: "g3", order: 0, enabled: true };
db.rules.push(r1);
deleteGroup(db, "g3");
push("s6_delete_group", [r1.groupId + "|" + String(db.rules.length)]);

// s7 names()
db.voicePools.push({ id: "vp1", name: "角色池" });
db.bgmPools.push({ id: "bp1", name: "配乐池" });
db.voices.push({ id: "v1", displayName: "女声" });
const nm = names(db);
push("s7_names", [String(nm[0].size) + "|" + String(nm[1].size) + "|" + String(nm[0].get("vp1") ?? "") + "|" + String(nm[1].get("v1") ?? "")]);

// s8 hasRulesFor
db.books.push({ name: "书A", origin: "src1" });
push("s8_has_rules", [String(hasRulesFor(db, "书A")) + "|" + String(hasRulesFor(db, "不存在的书"))]);

// s9 effectsFor：角色池指定音色 + 变声器
db.rules = [{ id: 2, name: "爆炸", pattern: "爆炸", useRegex: true, poolKind: "role", poolId: "", itemId: "v1", voiceEffect: "金属", groupId: "", order: 0, enabled: true }];
const eff1 = effectsFor(db, "书A", () => 0);
push("s9_effects_role", [String(eff1.length) + "|" + eff1.map((e) => e.label + ":" + String(e.voiceId) + ":" + e.voiceEffect).join(",")]);

// s10 配乐缺音轨 -> 丢弃
db.rules = [{ id: 3, name: "配乐", pattern: "配乐", useRegex: true, poolKind: "bgm", poolId: "", itemId: "t-missing", voiceEffect: "", groupId: "", order: 0, enabled: true }];
push("s10_effects_bgm_missing", [String(effectsFor(db, "书A", () => 0).length)]);

// s11 分组停用 -> 组内规则整体不生效
db.rules = [{ id: 4, name: "停用组", pattern: "停", useRegex: true, poolKind: "role", poolId: "", itemId: "v1", voiceEffect: "", groupId: "g2", order: 0, enabled: true }];
push("s11_effects_disabled_group", [String(effectsFor(db, "书A", () => 0).length)]);

process.stdout.write(JSON.stringify(scenarios));

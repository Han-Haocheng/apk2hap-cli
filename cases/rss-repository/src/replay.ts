import {
  AppCacheManagerLike,
  RssRepository,
  RssSource,
  RssSourceDaoStub,
  appCacheManager,
  appDb,
} from "./rssRepository.ts";

const scenarios: { scenario: string; pages: { text: string }[] }[] = [];
function push(name: string, rows: string[]): void {
  scenarios.push({ scenario: name, pages: rows.map((text) => ({ text })) });
}

const dao = new RssSourceDaoStub();
const repo = new RssRepository(dao);

function calls(): string {
  return dao.calls.join(",");
}

function source(url: string, order: number, group: string | null = null, enabled = true): RssSource {
  return new RssSource(url, "源" + url, group, null, enabled, order);
}

function resetAll(): void {
  dao.reset();
  appCacheManager.calls.length = 0;
  appDb.rssSourceDao.reset();
  appDb.rssArticleDao.calls.length = 0;
  appDb.cacheDao.calls.length = 0;
}

async function main(): Promise<void> {
  // s1
  resetAll();
  repo.getEnabledSources();
  repo.getEnabledSourcesBySearch("关键词");
  repo.getEnabledSourcesByGroup("组A");
  repo.getEnabledSourcesFiltered("关键词", "组A");
  repo.getEnabledSourcesFiltered("", "组A");
  repo.getEnabledSourcesFiltered("", "");
  push("s1_enabled_sources", ["calls=" + calls()]);

  // s2
  resetAll();
  repo.flowAll();
  repo.flowGroups();
  repo.getEnabledGroups();
  push("s2_flow_passthrough", ["calls=" + calls()]);

  // s3
  resetAll();
  dao.byKey = source("u1", 3);
  const found = await repo.getByKey("u1");
  push("s3_get_by_key", ["name=" + String(found === null ? "null" : found.sourceName) + "|calls=" + calls()]);

  // s4
  resetAll();
  await repo.insertSources([source("u1", 1), source("u2", 2)]);
  push("s4_insert", ["calls=" + calls()]);

  // s5
  resetAll();
  await repo.updateSources([source("u1", 5, "g1", false)]);
  push("s5_update", ["calls=" + calls()]);

  // s6
  resetAll();
  await repo.updateRedirectPolicy("u1", "followRedirects");
  push("s6_redirect", ["calls=" + calls()]);

  // s7
  resetAll();
  dao.minOrderValue = 10;
  await repo.topSources([source("u5", 5), source("u3", 3)]);
  push("s7_top", ["calls=" + calls()]);

  // s8
  resetAll();
  dao.maxOrderValue = 20;
  await repo.bottomSources([source("u5", 5), source("u3", 3)]);
  push("s8_bottom", ["calls=" + calls()]);

  // s9
  resetAll();
  await repo.disableSource(source("u1", 1, "g1", true));
  push("s9_disable", ["calls=" + calls()]);

  // s10
  resetAll();
  await repo.deleteSources([source("u1", 1), source("u2", 2)]);
  push("s10_delete_sources", [
    "repoDao=" + calls() + "|rss=" + appDb.rssSourceDao.calls.join(",") +
      "|article=" + appDb.rssArticleDao.calls.join(",") +
      "|cache=" + appDb.cacheDao.calls.join(",") +
      "|appCache=" + appCacheManager.calls.join(","),
  ]);

  // s11
  resetAll();
  await repo.deleteByIds(new Set<string>());
  const emptyCalls = calls();
  resetAll();
  dao.byIds = [source("u9", 9)];
  await repo.deleteByIds(new Set<string>(["u9"]));
  push("s11_delete_by_ids", ["empty=" + emptyCalls + "|nonEmpty=" + calls() + "|rssDeleted=" + appDb.rssSourceDao.calls.join(",")]);

  // s12
  resetAll();
  await repo.saveOrder([source("u1", 7), source("u2", 8)]);
  push("s12_save_order", ["calls=" + calls()]);

  // s13
  resetAll();
  dao.allValue = [source("u1", 30), source("u2", 10), source("u3", 20)];
  await repo.normalizeOrder();
  push("s13_normalize", ["calls=" + calls()]);

  // s14
  resetAll();
  await repo.setEnabled(new Set<string>(), true);
  const emptyDisabled = calls();
  resetAll();
  dao.byIds = [source("u1", 1, null, true), source("u2", 2, null, true)];
  await repo.setEnabled(new Set<string>(["u1", "u2"]), false);
  push("s14_set_enabled", ["empty=" + emptyDisabled + "|nonEmpty=" + calls()]);

  // s15
  resetAll();
  dao.byIds = [source("u1", 1, "a,b")];
  await repo.addGroup(new Set<string>(["u1"]), "c");
  const addCalls = calls();
  resetAll();
  dao.byIds = [source("u1", 1, "a,b,c")];
  await repo.removeGroup(new Set<string>(["u1"]), "a");
  const removeCalls = calls();
  resetAll();
  dao.byIds = [source("u1", 1, null)];
  await repo.addGroup(new Set<string>(["u1"]), "x,y");
  push("s15_group_add_remove", ["add=" + addCalls + "|remove=" + removeCalls + "|fromNull=" + calls()]);

  // s16
  resetAll();
  dao.byGroup = [source("u1", 1, "a,b")];
  await repo.renameGroup("a", "c");
  const renameCalls = calls();
  resetAll();
  dao.byGroup = [source("u1", 1, "a,b")];
  await repo.renameGroup("a", "");
  push("s16_rename_group", ["withNew=" + renameCalls + "|withoutNew=" + calls()]);

  // s17
  resetAll();
  dao.byGroup = [source("u1", 1, "a,b")];
  await repo.deleteGroup("a");
  push("s17_delete_group", ["calls=" + calls()]);

  // s18
  resetAll();
  dao.minOrderValue = -3;
  dao.maxOrderValue = 42;
  push("s18_orders", ["min=" + String(repo.getMinOrder()) + "|max=" + String(repo.getMaxOrder()) + "|calls=" + calls()]);

  process.stdout.write(JSON.stringify(scenarios));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

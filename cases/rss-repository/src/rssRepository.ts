// 由 RssRepository.kt 逐分支转写；dao/appDb/SourceHelp/实体助手均为边界替身的同形镜像
export const SPLIT_GROUP_PATTERN = /[,;，；]/;

export function isBlank(value: string): boolean {
  return value.trim().length === 0;
}

// 与上游 StringExtensions.splitNotBlank(regex) 等价
export function splitNotBlank(text: string, pattern: RegExp): string[] {
  return text
    .split(pattern)
    .map((part: string): string => part.trim())
    .filter((part: string): boolean => !isBlank(part));
}

export interface RssSourceData {
  sourceUrl: string;
  sourceName: string;
  sourceGroup: string | null;
  sourceComment: string | null;
  enabled: boolean;
  customOrder: number;
}

export class RssSource {
  sourceUrl: string;
  sourceName: string;
  sourceGroup: string | null;
  sourceComment: string | null;
  enabled: boolean;
  customOrder: number;

  constructor(
    sourceUrl = "",
    sourceName = "",
    sourceGroup: string | null = null,
    sourceComment: string | null = null,
    enabled = true,
    customOrder = 0,
  ) {
    this.sourceUrl = sourceUrl;
    this.sourceName = sourceName;
    this.sourceGroup = sourceGroup;
    this.sourceComment = sourceComment;
    this.enabled = enabled;
    this.customOrder = customOrder;
  }

  getKey(): string {
    return this.sourceUrl;
  }

  copy(changes: Map<string, string | number | boolean | null> | null = null): RssSource {
    const next = new RssSource(this.sourceUrl, this.sourceName, this.sourceGroup, this.sourceComment, this.enabled, this.customOrder);
    if (changes !== null) {
      for (const entry of changes.entries()) {
        const key = entry[0];
        if (key === "sourceUrl") next.sourceUrl = String(entry[1]);
        else if (key === "sourceName") next.sourceName = String(entry[1]);
        else if (key === "sourceGroup") next.sourceGroup = entry[1] === null ? null : String(entry[1]);
        else if (key === "sourceComment") next.sourceComment = entry[1] === null ? null : String(entry[1]);
        else if (key === "enabled") next.enabled = Boolean(entry[1]);
        else if (key === "customOrder") next.customOrder = Number(entry[1]);
      }
    }
    return next;
  }

  addGroup(groups: string): RssSource {
    if (this.sourceGroup !== null) {
      const set: string[] = [];
      for (const item of splitNotBlank(this.sourceGroup, SPLIT_GROUP_PATTERN)) {
        if (set.indexOf(item) < 0) set.push(item);
      }
      for (const item of splitNotBlank(groups, SPLIT_GROUP_PATTERN)) {
        if (set.indexOf(item) < 0) set.push(item);
      }
      this.sourceGroup = set.join(",");
    }
    if (this.sourceGroup === null || isBlank(this.sourceGroup)) this.sourceGroup = groups;
    return this;
  }

  removeGroup(groups: string): RssSource {
    if (this.sourceGroup !== null) {
      const current = splitNotBlank(this.sourceGroup, SPLIT_GROUP_PATTERN);
      const removed = splitNotBlank(groups, SPLIT_GROUP_PATTERN);
      const kept = current.filter((item: string): boolean => removed.indexOf(item) < 0);
      this.sourceGroup = kept.join(",");
    }
    return this;
  }
}

export class BookSource {
  bookSourceUrl = "";
  bookSourceName = "";

  constructor(bookSourceUrl = "", bookSourceName = "") {
    this.bookSourceUrl = bookSourceUrl;
    this.bookSourceName = bookSourceName;
  }
}

export interface RssSourceDao {
  readonly all: RssSource[];
  readonly minOrder: number;
  readonly maxOrder: number;
  flowEnabled(): FlowLike<RssSource[]>;
  flowEnabledBySearch(searchKey: string): FlowLike<RssSource[]>;
  flowEnabledByGroup(group: string): FlowLike<RssSource[]>;
  flowEnabledGroups(): FlowLike<string[]>;
  flowAll(): FlowLike<RssSource[]>;
  flowGroups(): FlowLike<string[]>;
  getByKey(key: string): RssSource | null;
  getRssSources(sourceUrls: string[]): RssSource[];
  getByGroup(group: string): RssSource[];
  insert(sources: RssSource[]): void;
  update(sources: RssSource[]): void;
  updateRedirectPolicy(sourceUrl: string, redirectPolicy: string): Promise<void>;
  delete(sourceUrl: string): void;
  enable(sourceUrl: string, enable: boolean): void;
}

export class FlowLike<T> {
  readonly tag: string;

  constructor(tag: string) {
    this.tag = tag;
  }
}

export class RssSourceDaoStub implements RssSourceDao {
  readonly calls: string[] = [];
  allValue: RssSource[] = [];
  minOrderValue = 0;
  maxOrderValue = 0;
  byKey: RssSource | null = null;
  byIds: RssSource[] = [];
  byGroup: RssSource[] = [];

  reset(): void {
    this.calls.length = 0;
    this.allValue = [];
    this.minOrderValue = 0;
    this.maxOrderValue = 0;
    this.byKey = null;
    this.byIds = [];
    this.byGroup = [];
  }

  get all(): RssSource[] {
    return this.allValue;
  }

  get minOrder(): number {
    return this.minOrderValue;
  }

  get maxOrder(): number {
    return this.maxOrderValue;
  }

  flowEnabled(): FlowLike<RssSource[]> {
    this.calls.push("flowEnabled");
    return new FlowLike<RssSource[]>("flowEnabled");
  }

  flowEnabledBySearch(searchKey: string): FlowLike<RssSource[]> {
    this.calls.push("flowEnabled:" + searchKey);
    return new FlowLike<RssSource[]>("flowEnabled");
  }

  flowEnabledByGroup(group: string): FlowLike<RssSource[]> {
    this.calls.push("flowEnabledByGroup:" + group);
    return new FlowLike<RssSource[]>("flowEnabledByGroup");
  }

  flowEnabledGroups(): FlowLike<string[]> {
    this.calls.push("flowEnabledGroups");
    return new FlowLike<string[]>("flowEnabledGroups");
  }

  flowAll(): FlowLike<RssSource[]> {
    this.calls.push("flowAll");
    return new FlowLike<RssSource[]>("flowAll");
  }

  flowGroups(): FlowLike<string[]> {
    this.calls.push("flowGroups");
    return new FlowLike<string[]>("flowGroups");
  }

  getByKey(key: string): RssSource | null {
    this.calls.push("getByKey:" + key);
    return this.byKey;
  }

  getRssSources(sourceUrls: string[]): RssSource[] {
    this.calls.push("getRssSources:" + sourceUrls.join(","));
    return this.byIds;
  }

  getByGroup(group: string): RssSource[] {
    this.calls.push("getByGroup:" + group);
    return this.byGroup;
  }

  insert(sources: RssSource[]): void {
    this.calls.push("insert:" + sources.map((item: RssSource): string => item.sourceUrl).join(","));
  }

  update(sources: RssSource[]): void {
    this.calls.push(
      "update:" + sources.map((item: RssSource): string => item.sourceUrl + "#" + String(item.customOrder) + "#" + String(item.enabled) + "#" + String(item.sourceGroup)).join(","),
    );
  }

  async updateRedirectPolicy(sourceUrl: string, redirectPolicy: string): Promise<void> {
    this.calls.push("updateRedirectPolicy:" + sourceUrl + ":" + redirectPolicy);
  }

  delete(sourceUrl: string): void {
    this.calls.push("delete:" + sourceUrl);
  }

  enable(sourceUrl: string, enable: boolean): void {
    this.calls.push("enable:" + sourceUrl + ":" + String(enable));
  }
}

export class BookSourceDaoStub {
  readonly calls: string[] = [];

  getBookSource(key: string): BookSource | null {
    this.calls.push("getBookSource:" + key);
    return null;
  }

  delete(key: string): void {
    this.calls.push("delete:" + key);
  }

  enable(key: string, enable: boolean): void {
    this.calls.push("enable:" + key + ":" + String(enable));
  }
}

export class RssArticleDaoStub {
  readonly calls: string[] = [];

  delete(key: string): void {
    this.calls.push("delete:" + key);
  }
}

export class CacheDaoStub {
  readonly calls: string[] = [];

  deleteSourceVariables(key: string): void {
    this.calls.push("deleteSourceVariables:" + key);
  }
}

export class AppDatabase {
  readonly rssSourceDao = new RssSourceDaoStub();
  readonly bookSourceDao = new BookSourceDaoStub();
  readonly rssArticleDao = new RssArticleDaoStub();
  readonly cacheDao = new CacheDaoStub();

  runInTransaction<T>(block: () => T): T {
    return block();
  }
}

export const appDb: AppDatabase = new AppDatabase();

export class AppCacheManagerLike {
  readonly calls: string[] = [];

  clearSourceVariables(): void {
    this.calls.push("clearSourceVariables");
  }
}

export const appCacheManager: AppCacheManagerLike = new AppCacheManagerLike();

export class SourceHelpLike {
  deleteRssSources(sources: RssSource[]): void {
    appDb.runInTransaction((): void => {
      for (const source of sources) {
        appDb.rssSourceDao.delete(source.sourceUrl);
        appDb.rssArticleDao.delete(source.sourceUrl);
        appDb.cacheDao.deleteSourceVariables(source.sourceUrl);
      }
    });
    appCacheManager.clearSourceVariables();
  }

  deleteRssSource(key: string): void {
    appDb.rssSourceDao.delete(key);
    appDb.rssArticleDao.delete(key);
    appDb.cacheDao.deleteSourceVariables(key);
    appCacheManager.clearSourceVariables();
  }
}

export const sourceHelp: SourceHelpLike = new SourceHelpLike();

export class RssRepository {
  private readonly dao: RssSourceDao;

  constructor(dao: RssSourceDao) {
    this.dao = dao;
  }

  getEnabledSources(): FlowLike<RssSource[]> {
    return this.dao.flowEnabled();
  }

  getEnabledSourcesBySearch(searchKey: string): FlowLike<RssSource[]> {
    return this.dao.flowEnabledBySearch(searchKey);
  }

  getEnabledSourcesByGroup(group: string): FlowLike<RssSource[]> {
    return this.dao.flowEnabledByGroup(group);
  }

  getEnabledSourcesFiltered(searchKey: string, group: string): FlowLike<RssSource[]> {
    if (searchKey.length > 0) return this.dao.flowEnabledBySearch(searchKey);
    if (group.length > 0) return this.dao.flowEnabledByGroup(group);
    return this.dao.flowEnabled();
  }

  getEnabledGroups(): FlowLike<string[]> {
    return this.dao.flowEnabledGroups();
  }

  flowAll(): FlowLike<RssSource[]> {
    return this.dao.flowAll();
  }

  flowGroups(): FlowLike<string[]> {
    return this.dao.flowGroups();
  }

  async getByKey(sourceUrl: string): Promise<RssSource | null> {
    return this.dao.getByKey(sourceUrl);
  }

  async insertSources(sources: RssSource[]): Promise<void> {
    this.dao.insert(sources);
  }

  async updateSources(sources: RssSource[]): Promise<void> {
    this.dao.update(sources);
  }

  async updateRedirectPolicy(sourceUrl: string, redirectPolicy: string): Promise<void> {
    await this.dao.updateRedirectPolicy(sourceUrl, redirectPolicy);
  }

  async topSources(sources: RssSource[]): Promise<void> {
    const minOrder = this.dao.minOrder - 1;
    const sortedSources = sources.slice().sort((left: RssSource, right: RssSource): number => left.customOrder - right.customOrder);
    const updates = sortedSources.map((source: RssSource, index: number): RssSource =>
      source.copy(new Map<string, string | number | boolean | null>([["customOrder", minOrder - index]])),
    );
    this.dao.update(updates);
  }

  async bottomSources(sources: RssSource[]): Promise<void> {
    const maxOrder = this.dao.maxOrder + 1;
    const sortedSources = sources.slice().sort((left: RssSource, right: RssSource): number => left.customOrder - right.customOrder);
    const updates = sortedSources.map((source: RssSource, index: number): RssSource =>
      source.copy(new Map<string, string | number | boolean | null>([["customOrder", maxOrder + index]])),
    );
    this.dao.update(updates);
  }

  async disableSource(source: RssSource): Promise<void> {
    this.dao.update([source.copy(new Map<string, string | number | boolean | null>([["enabled", false]]))]);
  }

  async deleteSources(sources: RssSource[]): Promise<void> {
    sourceHelp.deleteRssSources(sources);
  }

  async deleteByIds(ids: Set<string>): Promise<void> {
    if (ids.size === 0) return;
    sourceHelp.deleteRssSources(this.dao.getRssSources(Array.from(ids)));
  }

  async saveOrder(sources: RssSource[]): Promise<void> {
    const updated = sources.map((source: RssSource, index: number): RssSource =>
      source.copy(new Map<string, string | number | boolean | null>([["customOrder", index + 1]])),
    );
    this.dao.update(updated);
  }

  async normalizeOrder(): Promise<void> {
    const updated = this.dao.all.map((source: RssSource, index: number): RssSource =>
      source.copy(new Map<string, string | number | boolean | null>([["customOrder", index + 1]])),
    );
    this.dao.update(updated);
  }

  async setEnabled(ids: Set<string>, enabled: boolean): Promise<void> {
    if (ids.size === 0) return;
    const updated = this.dao.getRssSources(Array.from(ids)).map((source: RssSource): RssSource =>
      source.copy(new Map<string, string | number | boolean | null>([["enabled", enabled]])),
    );
    this.dao.update(updated);
  }

  async addGroup(ids: Set<string>, group: string): Promise<void> {
    if (ids.size === 0) return;
    const updated = this.dao.getRssSources(Array.from(ids)).map((source: RssSource): RssSource => source.copy().addGroup(group));
    this.dao.update(updated);
  }

  async removeGroup(ids: Set<string>, group: string): Promise<void> {
    if (ids.size === 0) return;
    const updated = this.dao.getRssSources(Array.from(ids)).map((source: RssSource): RssSource => source.copy().removeGroup(group));
    this.dao.update(updated);
  }

  async renameGroup(oldGroup: string, newGroup: string): Promise<void> {
    const sources = this.dao.getByGroup(oldGroup);
    for (const source of sources) {
      const raw = source.sourceGroup;
      if (raw === null) continue;
      const groups: string[] = [];
      for (const item of raw.split(",")) {
        if (groups.indexOf(item) < 0) groups.push(item);
      }
      const filtered = groups.filter((item: string): boolean => item !== oldGroup);
      if (newGroup.length > 0) filtered.push(newGroup);
      source.sourceGroup = filtered.join(",");
    }
    this.dao.update(sources);
  }

  async deleteGroup(group: string): Promise<void> {
    const sources = this.dao.getByGroup(group);
    for (const source of sources) {
      const raw = source.sourceGroup;
      if (raw === null) continue;
      const groups: string[] = [];
      for (const item of raw.split(",")) {
        if (groups.indexOf(item) < 0) groups.push(item);
      }
      const filtered = groups.filter((item: string): boolean => item !== group);
      source.sourceGroup = filtered.join(",");
    }
    this.dao.update(sources);
  }

  async deleteGroups(groups: string[]): Promise<void> {
    const toRemove = groups;
    const sources: RssSource[] = [];
    const byUrl: Map<string, RssSource> = new Map<string, RssSource>();
    for (const group of groups) {
      for (const source of this.dao.getByGroup(group)) {
        let current = byUrl.get(source.sourceUrl);
        if (current === undefined) {
          current = source;
          byUrl.set(source.sourceUrl, current);
          sources.push(current);
        }
        const raw = current.sourceGroup;
        if (raw !== null) {
          const set: string[] = [];
          for (const item of raw.split(",")) {
            if (set.indexOf(item) < 0) set.push(item);
          }
          const kept = set.filter((item: string): boolean => toRemove.indexOf(item) < 0);
          current.sourceGroup = kept.join(",");
        }
      }
    }
    if (sources.length > 0) this.dao.update(sources);
  }

  getMinOrder(): number {
    return this.dao.minOrder;
  }

  getMaxOrder(): number {
    return this.dao.maxOrder;
  }
}

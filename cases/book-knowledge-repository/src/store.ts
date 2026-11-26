// BookKnowledgeRepository 的 TS 转写主体（L2c 产物）：薄转发 + 参数夹取/去空白。
// 语义边界：DAO 由调用方注入（TS 侧是同步函数），withContext(Dispatchers.IO) 在 stub 里直接执行块。

export type BookCharacterProfile = {
  id: string;
  bookUrl: string;
  name: string;
  aliasesJson: string;
  role: string;
  status: number;
};

export type BookCharacterEvent = {
  id: string;
  bookUrl: string;
  characterId: string;
  chapterIndex: number | null;
  content: string;
};

export type BookCharacterRelation = {
  id: string;
  bookUrl: string;
  fromCharacterId: string;
  toCharacterId: string;
  relationType: string;
  status: number;
};

export type BookKnowledgeEntry = {
  id: string;
  bookUrl: string;
  type: string;
  title: string;
  content: string;
};

export type BookOutlineNode = {
  id: string;
  bookUrl: string;
  nodeType: string;
  title: string;
  summary: string;
};

export type BookKnowledgeDao = {
  searchCharacterProfiles(bookUrl: string, query: string, limit: number): BookCharacterProfile[];
  getCharacterProfiles(bookUrl: string, limit: number): BookCharacterProfile[];
  getCharacterProfile(bookUrl: string, idOrName: string): BookCharacterProfile | null;
  getCharacterEvents(
    bookUrl: string,
    characterId: string | null,
    maxChapterIndex: number | null,
    limit: number,
  ): BookCharacterEvent[];
  getCharacterRelations(bookUrl: string, characterId: string, limit: number): BookCharacterRelation[];
  getBookCharacterRelations(bookUrl: string, limit: number): BookCharacterRelation[];
  searchKnowledgeEntries(
    bookUrl: string,
    query: string,
    type: string | null,
    chapterIndex: number | null,
    limit: number,
  ): BookKnowledgeEntry[];
  getOutlineNodes(
    bookUrl: string,
    chapterIndex: number | null,
    nodeType: string | null,
    limit: number,
  ): BookOutlineNode[];
  upsertCharacterProfile(profile: BookCharacterProfile): void;
  upsertCharacterEvent(event: BookCharacterEvent): void;
  upsertCharacterRelation(relation: BookCharacterRelation): void;
  upsertKnowledgeEntry(entry: BookKnowledgeEntry): void;
  upsertOutlineNode(node: BookOutlineNode): void;
  deleteCharacterProfile(bookUrl: string, characterId: string): void;
  deleteRelationsForCharacter(characterId: string): void;
  deleteEventsForCharacter(bookUrl: string, characterId: string): void;
  deleteCharacterRelation(relationId: string): void;
  deleteKnowledgeEntry(entryId: string): void;
};

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function nonBlankOrNull(value: string | null): string | null {
  if (value === null) return null;
  const trimmed: string = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

export class BookKnowledgeRepository {
  static readonly MAX_CHARACTER_PROFILES: number = 500;

  private readonly dao: BookKnowledgeDao;

  constructor(dao: BookKnowledgeDao) {
    this.dao = dao;
  }

  searchCharacterProfiles(bookUrl: string, query: string, limit: number): BookCharacterProfile[] {
    return this.dao.searchCharacterProfiles(bookUrl, query.trim(), clamp(limit, 1, 30));
  }

  getCharacterProfiles(bookUrl: string, limit: number): BookCharacterProfile[] {
    return this.dao.getCharacterProfiles(
      bookUrl,
      clamp(limit, 1, BookKnowledgeRepository.MAX_CHARACTER_PROFILES),
    );
  }

  getCharacterProfile(bookUrl: string, idOrName: string): BookCharacterProfile | null {
    return this.dao.getCharacterProfile(bookUrl, idOrName.trim());
  }

  getCharacterEvents(
    bookUrl: string,
    characterId: string | null,
    maxChapterIndex: number | null,
    limit: number,
  ): BookCharacterEvent[] {
    return this.dao.getCharacterEvents(bookUrl, characterId, maxChapterIndex, clamp(limit, 1, 80));
  }

  getCharacterRelations(bookUrl: string, characterId: string, limit: number): BookCharacterRelation[] {
    return this.dao.getCharacterRelations(bookUrl, characterId, clamp(limit, 1, 80));
  }

  getBookCharacterRelations(bookUrl: string, limit: number): BookCharacterRelation[] {
    return this.dao.getBookCharacterRelations(bookUrl, clamp(limit, 1, 200));
  }

  searchKnowledgeEntries(
    bookUrl: string,
    query: string,
    type: string | null,
    chapterIndex: number | null,
    limit: number,
  ): BookKnowledgeEntry[] {
    return this.dao.searchKnowledgeEntries(
      bookUrl,
      query.trim(),
      nonBlankOrNull(type),
      chapterIndex,
      clamp(limit, 1, 80),
    );
  }

  getOutlineNodes(
    bookUrl: string,
    chapterIndex: number | null,
    nodeType: string | null,
    limit: number,
  ): BookOutlineNode[] {
    return this.dao.getOutlineNodes(bookUrl, chapterIndex, nonBlankOrNull(nodeType), clamp(limit, 1, 80));
  }

  upsertCharacterProfile(profile: BookCharacterProfile): void {
    this.dao.upsertCharacterProfile(profile);
  }

  upsertCharacterEvent(event: BookCharacterEvent): void {
    this.dao.upsertCharacterEvent(event);
  }

  upsertCharacterRelation(relation: BookCharacterRelation): void {
    this.dao.upsertCharacterRelation(relation);
  }

  upsertKnowledgeEntry(entry: BookKnowledgeEntry): void {
    this.dao.upsertKnowledgeEntry(entry);
  }

  upsertOutlineNode(node: BookOutlineNode): void {
    this.dao.upsertOutlineNode(node);
  }

  deleteCharacterProfile(
    bookUrl: string,
    characterId: string,
    deleteRelations: boolean,
    deleteEvents: boolean,
  ): void {
    this.dao.deleteCharacterProfile(bookUrl, characterId);
    if (deleteRelations) this.dao.deleteRelationsForCharacter(characterId);
    if (deleteEvents) this.dao.deleteEventsForCharacter(bookUrl, characterId);
  }

  deleteCharacterRelation(relationId: string): void {
    this.dao.deleteCharacterRelation(relationId);
  }

  deleteKnowledgeEntry(entryId: string): void {
    this.dao.deleteKnowledgeEntry(entryId);
  }
}

import {
  BookKnowledgeRepository,
  type BookCharacterEvent,
  type BookCharacterProfile,
  type BookCharacterRelation,
  type BookKnowledgeDao,
  type BookKnowledgeEntry,
  type BookOutlineNode,
} from "./store.ts";

type Scenario = { scenario: string; pages: { text: string }[] };

const scenarios: Scenario[] = [];

function push(name: string, rows: string[]): void {
  const existing: Scenario | undefined = scenarios.find((item: Scenario) => item.scenario === name);
  if (existing !== undefined) {
    for (const text of rows) existing.pages.push({ text: text });
    return;
  }
  scenarios.push({ scenario: name, pages: rows.map((text: string) => ({ text: text })) });
}

function show(value: number | null): string {
  return value === null ? "null" : String(value);
}

function showText(value: string | null): string {
  return value === null ? "null" : value;
}

class FakeDao implements BookKnowledgeDao {
  readonly log: string[] = [];

  searchCharacterProfiles(bookUrl: string, query: string, limit: number): BookCharacterProfile[] {
    this.log.push("searchProfiles(" + bookUrl + "|" + query + "|" + String(limit) + ")");
    return [{ id: "p1", bookUrl: bookUrl, name: "Alice", aliasesJson: "[]", role: "", status: 1 }];
  }

  getCharacterProfiles(bookUrl: string, limit: number): BookCharacterProfile[] {
    this.log.push("getProfiles(" + bookUrl + "|" + String(limit) + ")");
    return [{ id: "p2", bookUrl: bookUrl, name: "Bob", aliasesJson: "[]", role: "", status: 1 }];
  }

  getCharacterProfile(bookUrl: string, idOrName: string): BookCharacterProfile | null {
    this.log.push("getProfile(" + bookUrl + "|" + idOrName + ")");
    return null;
  }

  getCharacterEvents(
    bookUrl: string,
    characterId: string | null,
    maxChapterIndex: number | null,
    limit: number,
  ): BookCharacterEvent[] {
    this.log.push("events(" + bookUrl + "|" + showText(characterId) + "|" +
      show(maxChapterIndex) + "|" + String(limit) + ")");
    return [];
  }

  getCharacterRelations(bookUrl: string, characterId: string, limit: number): BookCharacterRelation[] {
    this.log.push("relations(" + bookUrl + "|" + characterId + "|" + String(limit) + ")");
    return [];
  }

  getBookCharacterRelations(bookUrl: string, limit: number): BookCharacterRelation[] {
    this.log.push("bookRelations(" + bookUrl + "|" + String(limit) + ")");
    return [];
  }

  searchKnowledgeEntries(
    bookUrl: string,
    query: string,
    type: string | null,
    chapterIndex: number | null,
    limit: number,
  ): BookKnowledgeEntry[] {
    this.log.push("searchEntries(" + bookUrl + "|" + query + "|" + showText(type) + "|" +
      show(chapterIndex) + "|" + String(limit) + ")");
    return [];
  }

  getOutlineNodes(
    bookUrl: string,
    chapterIndex: number | null,
    nodeType: string | null,
    limit: number,
  ): BookOutlineNode[] {
    this.log.push("outline(" + bookUrl + "|" + show(chapterIndex) + "|" + showText(nodeType) + "|" +
      String(limit) + ")");
    return [];
  }

  upsertCharacterProfile(profile: BookCharacterProfile): void {
    this.log.push("upsertProfile=" + profile.id + "/" + profile.name);
  }

  upsertCharacterEvent(event: BookCharacterEvent): void {
    this.log.push("upsertEvent=" + event.id + "/" + event.content);
  }

  upsertCharacterRelation(relation: BookCharacterRelation): void {
    this.log.push("upsertRelation=" + relation.id + "/" + relation.relationType);
  }

  upsertKnowledgeEntry(entry: BookKnowledgeEntry): void {
    this.log.push("upsertEntry=" + entry.id + "/" + entry.type);
  }

  upsertOutlineNode(node: BookOutlineNode): void {
    this.log.push("upsertOutline=" + node.id + "/" + node.nodeType);
  }

  deleteCharacterProfile(bookUrl: string, characterId: string): void {
    this.log.push("deleteProfile(" + bookUrl + "|" + characterId + ")");
  }

  deleteRelationsForCharacter(characterId: string): void {
    this.log.push("deleteRelations(" + characterId + ")");
  }

  deleteEventsForCharacter(bookUrl: string, characterId: string): void {
    this.log.push("deleteEvents(" + bookUrl + "|" + characterId + ")");
  }

  deleteCharacterRelation(relationId: string): void {
    this.log.push("deleteRelation(" + relationId + ")");
  }

  deleteKnowledgeEntry(entryId: string): void {
    this.log.push("deleteEntry(" + entryId + ")");
  }
}

function calls(name: string, dao: FakeDao): void {
  push(name, ["calls=" + dao.log.join(",")]);
  dao.log.length = 0;
}

const dao = new FakeDao();
const repo = new BookKnowledgeRepository(dao);

// s1
repo.searchCharacterProfiles("m1", "  alice  ", 0);
repo.searchCharacterProfiles("m1", " bob ", 99);
repo.searchCharacterProfiles("m1", "carol", 5);
calls("s1_search_profiles", dao);

// s2
repo.getCharacterProfiles("m1", 0);
repo.getCharacterProfiles("m1", 100000);
repo.getCharacterProfiles("m1", 120);
push("s2_get_profiles", ["max=" + String(BookKnowledgeRepository.MAX_CHARACTER_PROFILES)]);
calls("s2_get_profiles", dao);

// s3
repo.getCharacterProfile("m1", "  p1  ");
repo.getCharacterProfile("m1", "Alice");
calls("s3_get_profile", dao);

// s4
repo.getCharacterEvents("m1", null, null, -5);
repo.getCharacterEvents("m1", "p1", 12, 1000);
calls("s4_events", dao);

// s5
repo.getCharacterRelations("m1", "p1", 0);
repo.getCharacterRelations("m1", "p1", 999);
calls("s5_relations", dao);

// s6
repo.getBookCharacterRelations("m1", 9999);
repo.getBookCharacterRelations("m1", 3);
calls("s6_book_relations", dao);

// s7
repo.searchKnowledgeEntries("m1", "  sword  ", "  ", null, 0);
repo.searchKnowledgeEntries("m1", "map", " rule ", 5, 999);
calls("s7_knowledge_search", dao);

// s8
repo.getOutlineNodes("m1", null, "   ", 999);
repo.getOutlineNodes("m1", 7, " arc ", 0);
calls("s8_outline", dao);

// s9
repo.upsertCharacterProfile({ id: "p9", bookUrl: "m1", name: "Nine", aliasesJson: "[]", role: "", status: 1 });
repo.upsertCharacterEvent({ id: "e9", bookUrl: "m1", characterId: "p9", chapterIndex: null, content: "event" });
repo.upsertCharacterRelation({
  id: "r9", bookUrl: "m1", fromCharacterId: "p9", toCharacterId: "p8",
  relationType: "friend", status: 1,
});
repo.upsertKnowledgeEntry({ id: "k9", bookUrl: "m1", type: "location", title: "Keep", content: "text" });
repo.upsertOutlineNode({ id: "o9", bookUrl: "m1", nodeType: "arc", title: "Arc", summary: "s" });
calls("s9_upserts", dao);

// s10
repo.deleteCharacterProfile("m1", "p1", true, true);
calls("s10_delete_profile_both", dao);

// s11
repo.deleteCharacterProfile("m1", "p1", false, false);
calls("s11_delete_profile_none", dao);

// s12
repo.deleteCharacterRelation("r1");
repo.deleteKnowledgeEntry("k1");
calls("s12_delete_single", dao);

process.stdout.write(JSON.stringify(scenarios));

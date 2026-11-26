import {
  AiChatDaoStub,
  AiChatRepository,
  type AiChatConversation,
  type AiChatMessage,
  type BranchCount,
  type MessagePart,
} from "./aiChatRepository.ts";

const scenarios: { scenario: string; pages: { text: string }[] }[] = [];
const id32Regex = /[0-9a-f]{32}/g;

function norm(value: string): string {
  return value.replace(id32Regex, "<id32>");
}

function push(name: string, rows: string[]): void {
  scenarios.push({ scenario: name, pages: rows.map((text) => ({ text: norm(text) })) });
}

const dao = new AiChatDaoStub();
const repo = new AiChatRepository(dao);

function callsText(): string {
  return dao.calls.join(",");
}

function listText(items: string[]): string {
  return "[" + items.join(", ") + "]";
}

function textPart(): MessagePart {
  return { kind: "text", text: "你好" };
}

function reasoningPart(): MessagePart {
  return { kind: "reasoning", text: "先想想" };
}

function message(
  id: string,
  parentMessageId: string | null,
  branchIndex: number,
  isSelected: boolean,
): AiChatMessage {
  return {
    id: id,
    conversationId: "c1",
    role: "assistant",
    partsJson: "[]",
    createdAt: 0,
    branchIndex: branchIndex,
    isSelected: isSelected,
    parentMessageId: parentMessageId,
    thinkingDuration: 0,
  };
}

async function main(): Promise<void> {
  // s1
  dao.reset();
  const conversationsFlow = repo.observeConversations();
  const messagesFlow = repo.observeMessages("c1");
  const selectedFlow = repo.observeSelectedMessages("c1");
  push("s1_observe_forward", [
    "convSame=" + String(conversationsFlow === dao.conversationsFlow) +
      "|msgSame=" + String(messagesFlow === dao.messagesFlow) +
      "|selSame=" + String(selectedFlow === dao.messagesFlow) +
      "|calls=" + callsText(),
  ]);

  // s2
  dao.reset();
  dao.conversationById = { id: "c1", title: "标题A", reasoningLevel: "auto", modelProfileId: null, createdAt: 0, updatedAt: 0 };
  const conversation = await repo.getConversation("c1");
  push("s2_get_conversation", ["title=" + (conversation === null ? "null" : conversation.title) + "|calls=" + callsText()]);

  // s3
  dao.reset();
  const created = await repo.createConversation("新会话");
  push("s3_create_conversation", [
    "id=" + created.id + "|title=" + created.title + "|timeSame=" + String(created.createdAt === created.updatedAt) + "|calls=" + callsText(),
  ]);

  // s4
  dao.reset();
  const saved = await repo.saveMessage("c1", "user", [textPart(), reasoningPart()], null, 120);
  push("s4_save_message", [
    "id=" + saved.id + "|role=" + saved.role + "|branch=" + String(saved.branchIndex) + "|sel=" + String(saved.isSelected) +
      "|parent=" + (saved.parentMessageId === null ? "null" : saved.parentMessageId) + "|think=" + String(saved.thinkingDuration) +
      "|parts=" + saved.partsJson + "|calls=" + callsText(),
  ]);

  // s5
  dao.reset();
  dao.branchCountValue = 2;
  dao.branches = [message("b0", "p1", 0, true), message("b1", "p1", 1, true)];
  const regenerated = await repo.saveRegeneratedMessage("c1", "assistant", [textPart()], "p1", 55);
  const deselected = dao.messages
    .filter((item: AiChatMessage): boolean => item.parentMessageId === "p1" && !item.isSelected)
    .map((item: AiChatMessage): string => item.id)
    .sort();
  push("s5_save_regenerated", [
    "branch=" + String(regenerated.branchIndex) + "|sel=" + String(regenerated.isSelected) +
      "|parent=" + (regenerated.parentMessageId === null ? "null" : regenerated.parentMessageId) +
      "|deselected=" + listText(deselected) + "|calls=" + callsText(),
  ]);

  // s6
  dao.reset();
  dao.messageById = message("m2", "p1", 1, false);
  dao.branches = [message("m1", "p1", 0, true), message("m2", "p1", 1, false)];
  await repo.selectBranch("m2");
  const selectedIds = dao.messages
    .filter((item: AiChatMessage): boolean => item.isSelected)
    .map((item: AiChatMessage): string => item.id)
    .sort();
  push("s6_select_branch", ["calls=" + callsText() + "|selected=" + listText(selectedIds)]);

  // s7
  dao.reset();
  dao.messageById = null;
  await repo.selectBranch("m9");
  push("s7_select_branch_missing", ["calls=" + callsText()]);

  // s8
  dao.reset();
  dao.branches = [message("b0", "p1", 0, true), message("b1", "p1", 1, true)];
  const branches = await repo.getBranches("p1");
  push("s8_get_branches", [
    "size=" + String(branches.length) + "|ids=" + listText(branches.map((item: AiChatMessage): string => item.id)) + "|calls=" + callsText(),
  ]);

  // s9
  dao.reset();
  const rows: BranchCount[] = [
    { parentMessageId: "p1", cnt: 2 },
    { parentMessageId: "p2", cnt: 3 },
  ];
  dao.branchCounts = rows;
  const counts = await repo.getBranchCounts("c1");
  const pairs: string[] = [];
  for (const key of Array.from(counts.keys()).sort()) {
    pairs.push(key + "=" + String(counts.get(key)));
  }
  push("s9_branch_counts", ["map=" + pairs.join(",") + "|calls=" + callsText()]);

  // s10
  dao.reset();
  await repo.updateConversationTitle("c1", "新标题");
  push("s10_update_title", ["calls=" + callsText()]);

  // s11
  dao.reset();
  await repo.updateReasoningLevel("c1", "high");
  push("s11_update_reasoning", ["calls=" + callsText()]);

  // s12
  dao.reset();
  await repo.deleteConversation("c1");
  push("s12_delete_conversation", ["calls=" + callsText()]);

  // s13
  dao.reset();
  const empty = await repo.saveMessage("c1", "assistant", [], "p0", 0);
  push("s13_empty_parts", ["parts=" + empty.partsJson + "|branch=" + String(empty.branchIndex) + "|calls=" + callsText()]);

  process.stdout.write(JSON.stringify(scenarios));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

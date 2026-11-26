// 由 AiChatRepository.kt 逐分支转写；dao / gateway / Flow / Json 均为边界替身的同形镜像
export interface AiChatConversation {
  id: string;
  title: string;
  reasoningLevel: string;
  modelProfileId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface AiChatMessage {
  id: string;
  conversationId: string;
  role: string;
  partsJson: string;
  createdAt: number;
  branchIndex: number;
  isSelected: boolean;
  parentMessageId: string | null;
  thinkingDuration: number;
}

export interface BranchCount {
  parentMessageId: string;
  cnt: number;
}

export type MessagePart =
  | { kind: "text"; text: string }
  | { kind: "reasoning"; text: string }
  | { kind: "tool"; toolCallId: string; toolName: string; input: string; output: string; approvalState: string; rawType: string; metadata: string | null }
  | { kind: "book_result"; bookUrl: string; name: string; author: string; origin: string | null }
  | { kind: "tool_call"; id: string; name: string; arguments: string }
  | { kind: "tool_result"; callId: string; name: string; content: string };

export class StubFlow<T> {
  readonly tag: string;

  constructor(tag: string) {
    this.tag = tag;
  }
}

function quoteJson(value: string): string {
  let out = "\"";
  for (let i = 0; i < value.length; i = i + 1) {
    const c = value.charAt(i);
    if (c === "\"") out = out + "\\\"";
    else if (c === "\\") out = out + "\\\\";
    else if (c === "\n") out = out + "\\n";
    else if (c === "\r") out = out + "\\r";
    else if (c === "\t") out = out + "\\t";
    else out = out + c;
  }
  return out + "\"";
}

// 与 stub 里的 Json 同格式：classDiscriminator=type、显式 null
export function encodeParts(parts: MessagePart[]): string {
  const encoded = parts.map((part: MessagePart): string => encodePart(part));
  return "[" + encoded.join(",") + "]";
}

function encodePart(part: MessagePart): string {
  if (part.kind === "text") {
    return "{\"type\":" + quoteJson("text") + ",\"text\":" + quoteJson(part.text) + "}";
  }
  if (part.kind === "reasoning") {
    return "{\"type\":" + quoteJson("reasoning") + ",\"text\":" + quoteJson(part.text) + "}";
  }
  if (part.kind === "tool") {
    return "{\"type\":" + quoteJson("tool") +
      ",\"toolCallId\":" + quoteJson(part.toolCallId) +
      ",\"toolName\":" + quoteJson(part.toolName) +
      ",\"input\":" + quoteJson(part.input) +
      ",\"output\":" + quoteJson(part.output) +
      ",\"approvalState\":" + quoteJson(part.approvalState) +
      ",\"rawType\":" + quoteJson(part.rawType) +
      ",\"metadata\":" + (part.metadata === null ? "null" : quoteJson(part.metadata)) +
      "}";
  }
  if (part.kind === "book_result") {
    return "{\"type\":" + quoteJson("book_result") +
      ",\"bookUrl\":" + quoteJson(part.bookUrl) +
      ",\"name\":" + quoteJson(part.name) +
      ",\"author\":" + quoteJson(part.author) +
      ",\"origin\":" + (part.origin === null ? "null" : quoteJson(part.origin)) +
      "}";
  }
  if (part.kind === "tool_call") {
    return "{\"type\":" + quoteJson("tool_call") +
      ",\"id\":" + quoteJson(part.id) +
      ",\"name\":" + quoteJson(part.name) +
      ",\"arguments\":" + quoteJson(part.arguments) +
      "}";
  }
  return "{\"type\":" + quoteJson("tool_result") +
    ",\"callId\":" + quoteJson(part.callId) +
    ",\"name\":" + quoteJson(part.name) +
    ",\"content\":" + quoteJson(part.content) +
    "}";
}

export interface AiChatDao {
  observeConversations(): StubFlow<AiChatConversation[]>;
  observeMessages(conversationId: string): StubFlow<AiChatMessage[]>;
  observeSelectedMessages(conversationId: string): StubFlow<AiChatMessage[]>;
  getConversation(id: string): Promise<AiChatConversation | null>;
  getMessage(id: string): Promise<AiChatMessage | null>;
  insertConversation(conversation: AiChatConversation): Promise<void>;
  insertMessage(message: AiChatMessage): Promise<void>;
  touchConversation(conversationId: string, updatedAt: number): Promise<void>;
  countBranches(parentMessageId: string): Promise<number>;
  getBranches(parentMessageId: string): Promise<AiChatMessage[]>;
  getBranchCounts(conversationId: string): Promise<BranchCount[]>;
  selectBranch(messageId: string): Promise<void>;
  updateConversationTitle(conversationId: string, title: string, updatedAt: number): Promise<void>;
  updateConversationReasoningLevel(conversationId: string, reasoningLevel: string, updatedAt: number): Promise<void>;
  deleteMessagesByConversation(conversationId: string): Promise<void>;
  deleteConversation(conversationId: string): Promise<void>;
}

export class AiChatDaoStub implements AiChatDao {
  readonly calls: string[] = [];
  readonly conversations: AiChatConversation[] = [];
  readonly messages: AiChatMessage[] = [];
  conversationById: AiChatConversation | null = null;
  messageById: AiChatMessage | null = null;
  branches: AiChatMessage[] = [];
  branchCounts: BranchCount[] = [];
  branchCountValue = 0;
  conversationsFlow: StubFlow<AiChatConversation[]> = new StubFlow<AiChatConversation[]>("conv");
  messagesFlow: StubFlow<AiChatMessage[]> = new StubFlow<AiChatMessage[]>("msg");

  reset(): void {
    this.calls.length = 0;
    this.conversations.length = 0;
    this.messages.length = 0;
    this.conversationById = null;
    this.messageById = null;
    this.branches = [];
    this.branchCounts = [];
    this.branchCountValue = 0;
    this.conversationsFlow = new StubFlow<AiChatConversation[]>("conv");
    this.messagesFlow = new StubFlow<AiChatMessage[]>("msg");
  }

  observeConversations(): StubFlow<AiChatConversation[]> {
    this.calls.push("observeConversations");
    return this.conversationsFlow;
  }

  observeMessages(conversationId: string): StubFlow<AiChatMessage[]> {
    this.calls.push("observeMessages:" + conversationId);
    return this.messagesFlow;
  }

  observeSelectedMessages(conversationId: string): StubFlow<AiChatMessage[]> {
    this.calls.push("observeSelectedMessages:" + conversationId);
    return this.messagesFlow;
  }

  async getConversation(id: string): Promise<AiChatConversation | null> {
    this.calls.push("getConversation:" + id);
    return this.conversationById;
  }

  async getMessage(id: string): Promise<AiChatMessage | null> {
    this.calls.push("getMessage:" + id);
    return this.messageById;
  }

  async insertConversation(conversation: AiChatConversation): Promise<void> {
    this.calls.push("insertConversation:" + conversation.id + ":" + conversation.title);
    this.conversations.push(conversation);
  }

  async insertMessage(message: AiChatMessage): Promise<void> {
    this.calls.push("insertMessage:" + message.id + ":" + String(message.isSelected) + ":" + String(message.branchIndex));
    const index = this.messages.findIndex((item: AiChatMessage): boolean => item.id === message.id);
    if (index >= 0) this.messages.splice(index, 1);
    this.messages.push(message);
  }

  async touchConversation(conversationId: string, updatedAt: number): Promise<void> {
    this.calls.push("touchConversation:" + conversationId);
  }

  async countBranches(parentMessageId: string): Promise<number> {
    this.calls.push("countBranches:" + parentMessageId);
    return this.branchCountValue;
  }

  async getBranches(parentMessageId: string): Promise<AiChatMessage[]> {
    this.calls.push("getBranches:" + parentMessageId);
    return this.branches.slice();
  }

  async getBranchCounts(conversationId: string): Promise<BranchCount[]> {
    this.calls.push("getBranchCounts:" + conversationId);
    return this.branchCounts;
  }

  async selectBranch(messageId: string): Promise<void> {
    this.calls.push("selectBranch:" + messageId);
  }

  async updateConversationTitle(conversationId: string, title: string, updatedAt: number): Promise<void> {
    this.calls.push("updateTitle:" + conversationId + ":" + title + ":" + String(updatedAt > 0));
  }

  async updateConversationReasoningLevel(conversationId: string, reasoningLevel: string, updatedAt: number): Promise<void> {
    this.calls.push("updateReasoning:" + conversationId + ":" + reasoningLevel + ":" + String(updatedAt > 0));
  }

  async deleteMessagesByConversation(conversationId: string): Promise<void> {
    this.calls.push("deleteMessages:" + conversationId);
  }

  async deleteConversation(conversationId: string): Promise<void> {
    this.calls.push("deleteConversation:" + conversationId);
  }
}

export interface AiChatGateway {
  observeConversations(): StubFlow<AiChatConversation[]>;
  observeMessages(conversationId: string): StubFlow<AiChatMessage[]>;
  observeSelectedMessages(conversationId: string): StubFlow<AiChatMessage[]>;
  getConversation(id: string): Promise<AiChatConversation | null>;
  createConversation(title?: string): Promise<AiChatConversation>;
  saveMessage(conversationId: string, role: string, parts: MessagePart[], parentMessageId?: string | null, thinkingDuration?: number): Promise<AiChatMessage>;
  saveRegeneratedMessage(conversationId: string, role: string, parts: MessagePart[], parentMessageId: string, thinkingDuration?: number): Promise<AiChatMessage>;
  selectBranch(messageId: string): Promise<void>;
  getBranches(parentMessageId: string): Promise<AiChatMessage[]>;
  getBranchCounts(conversationId: string): Promise<Map<string, number>>;
  updateConversationTitle(conversationId: string, title: string): Promise<void>;
  updateReasoningLevel(conversationId: string, reasoningLevel: string): Promise<void>;
  deleteConversation(conversationId: string): Promise<void>;
}

export class AiChatRepository implements AiChatGateway {
  private readonly aiChatDao: AiChatDao;

  constructor(aiChatDao: AiChatDao) {
    this.aiChatDao = aiChatDao;
  }

  observeConversations(): StubFlow<AiChatConversation[]> {
    return this.aiChatDao.observeConversations();
  }

  observeMessages(conversationId: string): StubFlow<AiChatMessage[]> {
    return this.aiChatDao.observeMessages(conversationId);
  }

  observeSelectedMessages(conversationId: string): StubFlow<AiChatMessage[]> {
    return this.aiChatDao.observeSelectedMessages(conversationId);
  }

  async getConversation(id: string): Promise<AiChatConversation | null> {
    return this.aiChatDao.getConversation(id);
  }

  async createConversation(title = "New Chat"): Promise<AiChatConversation> {
    const now = Date.now();
    const conversation: AiChatConversation = {
      id: this.newId("chat"),
      title: title,
      reasoningLevel: "auto",
      modelProfileId: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.aiChatDao.insertConversation(conversation);
    return conversation;
  }

  async saveMessage(
    conversationId: string,
    role: string,
    parts: MessagePart[],
    parentMessageId: string | null = null,
    thinkingDuration = 0,
  ): Promise<AiChatMessage> {
    const now = Date.now();
    const message: AiChatMessage = {
      id: this.newId("message"),
      conversationId: conversationId,
      role: role,
      partsJson: encodeParts(parts),
      createdAt: now,
      branchIndex: 0,
      isSelected: true,
      parentMessageId: parentMessageId,
      thinkingDuration: thinkingDuration,
    };
    await this.aiChatDao.insertMessage(message);
    await this.aiChatDao.touchConversation(conversationId, now);
    return message;
  }

  async saveRegeneratedMessage(
    conversationId: string,
    role: string,
    parts: MessagePart[],
    parentMessageId: string,
    thinkingDuration = 0,
  ): Promise<AiChatMessage> {
    const branchCount = await this.aiChatDao.countBranches(parentMessageId);
    const now = Date.now();
    const siblings = await this.aiChatDao.getBranches(parentMessageId);
    for (const sibling of siblings) {
      const deselected: AiChatMessage = {
        id: sibling.id,
        conversationId: sibling.conversationId,
        role: sibling.role,
        partsJson: sibling.partsJson,
        createdAt: sibling.createdAt,
        branchIndex: sibling.branchIndex,
        isSelected: false,
        parentMessageId: sibling.parentMessageId,
        thinkingDuration: sibling.thinkingDuration,
      };
      await this.aiChatDao.insertMessage(deselected);
    }
    const message: AiChatMessage = {
      id: this.newId("message"),
      conversationId: conversationId,
      role: role,
      partsJson: encodeParts(parts),
      createdAt: now,
      branchIndex: branchCount,
      isSelected: true,
      parentMessageId: parentMessageId,
      thinkingDuration: thinkingDuration,
    };
    await this.aiChatDao.insertMessage(message);
    await this.aiChatDao.touchConversation(conversationId, now);
    return message;
  }

  async selectBranch(messageId: string): Promise<void> {
    const message = await this.aiChatDao.getMessage(messageId);
    if (message === null) return;
    const parentId = message.parentMessageId;
    if (parentId === null) return;
    const siblings = await this.aiChatDao.getBranches(parentId);
    for (const sibling of siblings) {
      const deselected: AiChatMessage = {
        id: sibling.id,
        conversationId: sibling.conversationId,
        role: sibling.role,
        partsJson: sibling.partsJson,
        createdAt: sibling.createdAt,
        branchIndex: sibling.branchIndex,
        isSelected: false,
        parentMessageId: sibling.parentMessageId,
        thinkingDuration: sibling.thinkingDuration,
      };
      await this.aiChatDao.insertMessage(deselected);
    }
    await this.aiChatDao.selectBranch(messageId);
  }

  async getBranches(parentMessageId: string): Promise<AiChatMessage[]> {
    return this.aiChatDao.getBranches(parentMessageId);
  }

  async getBranchCounts(conversationId: string): Promise<Map<string, number>> {
    const rows = await this.aiChatDao.getBranchCounts(conversationId);
    const result: Map<string, number> = new Map<string, number>();
    for (const row of rows) {
      result.set(row.parentMessageId, row.cnt);
    }
    return result;
  }

  async updateConversationTitle(conversationId: string, title: string): Promise<void> {
    await this.aiChatDao.updateConversationTitle(conversationId, title, Date.now());
  }

  async updateReasoningLevel(conversationId: string, reasoningLevel: string): Promise<void> {
    await this.aiChatDao.updateConversationReasoningLevel(conversationId, reasoningLevel, Date.now());
  }

  async deleteConversation(conversationId: string): Promise<void> {
    await this.aiChatDao.deleteMessagesByConversation(conversationId);
    await this.aiChatDao.deleteConversation(conversationId);
  }

  // 真实为 Uuid.random()；replay 侧按 32 位十六进制统一归一化（见 harness 的 norm）
  private newId(prefix: string): string {
    return prefix + "_" + "11111111222233334444555555555555";
  }
}

import { chatDocuments, uniqueIds, utcLabel } from "./chat.ts";
import type { ArchiveFiles, ArchiveFormat, ChatMessage, ParsedArchive } from "./types.ts";

/**
 * Other assistants' exports (roadmap D4, D-076): ChatGPT and Claude conversation archives. Neither
 * vendor publishes a schema; these parsers follow the layouts community parsers document (checked
 * 2026-12-03) and accept the known variants. Your messages are authored "You"; the assistant's
 * replies keep its name, because they are model output, not things you said.
 */

const decode = (b: Uint8Array | undefined): unknown => {
  if (!b) return undefined;
  try {
    // Strip a byte-order mark (code point FEFF); built from its number so no invisible
    // character sits in the source (source-hygiene test).
    const text = new TextDecoder().decode(b);
    return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return undefined;
  }
};
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Seconds (ChatGPT, often fractional) or an ISO string (Claude) → ms UTC. */
function time(v: unknown): number {
  if (typeof v === "number" && Number.isFinite(v)) return Math.round(v < 1e12 ? v * 1000 : v);
  if (typeof v === "string") return Date.parse(v);
  return Number.NaN;
}

const conversationsFile = (a: ArchiveFiles) =>
  [...a.files.keys()].find((p) => /(?:^|\/)conversations\.json$/i.test(p));

/** The parsed conversations.json array, or null. */
function conversations(a: ArchiveFiles): unknown[] | null {
  const p = conversationsFile(a);
  const v = p ? decode(a.files.get(p)) : undefined;
  return Array.isArray(v) ? v : null;
}

export function isChatGpt(a: ArchiveFiles): boolean {
  const c = conversations(a);
  return Boolean(c?.length && "mapping" in obj(c[0]));
}

export function isClaude(a: ArchiveFiles): boolean {
  const c = conversations(a);
  const first = obj(c?.[0]);
  return Boolean(
    c?.length && ("chat_messages" in first || (Array.isArray(first.messages) && "uuid" in first)),
  );
}

/** Text of a ChatGPT message's content: string parts only (images and tool payloads skipped). */
function chatGptText(content: unknown): string {
  const c = obj(content);
  const type = str(c.content_type);
  if (type && !["text", "multimodal_text"].includes(type)) return "";
  const parts = Array.isArray(c.parts) ? c.parts : [];
  return parts
    .filter((p): p is string => typeof p === "string")
    .join("\n")
    .trim();
}

/**
 * ChatGPT stores each conversation as a tree (`mapping`): edits and regenerations are branches.
 * The conversation as the user last saw it is the path from `current_node` up to the root.
 */
export function parseChatGpt(archive: ArchiveFiles): ParsedArchive {
  return parseAssistant(archive, "chatgpt", (raw) => {
    const c = obj(raw);
    const mapping = obj(c.mapping);
    const path: Record<string, unknown>[] = [];
    let node = str(c.current_node);
    const seen = new Set<string>();
    // No current_node: fall back to every node in time order.
    if (!node || !(node in mapping)) {
      for (const n of Object.values(mapping)) path.push(obj(n));
      path.sort((a, b) => time(obj(a.message).create_time) - time(obj(b.message).create_time));
    } else {
      while (node && !seen.has(node) && node in mapping) {
        seen.add(node);
        const n = obj(mapping[node]);
        path.unshift(n);
        node = str(n.parent);
      }
    }
    const fallback = time(c.create_time);
    const messages: ChatMessage[] = [];
    for (const n of path) {
      const m = obj(n.message);
      const role = str(obj(m.author).role);
      if (role !== "user" && role !== "assistant") continue;
      const meta = obj(m.metadata);
      if (meta.is_visually_hidden_from_conversation === true) continue;
      const text = chatGptText(m.content);
      if (!text) continue;
      const t = time(m.create_time);
      const ts = Number.isNaN(t) ? fallback : t;
      if (Number.isNaN(ts)) continue;
      messages.push({
        id: str(m.id) || str(n.id) || `m${messages.length}`,
        ts,
        author: role === "user" ? "You" : "ChatGPT",
        text,
        ...utcLabel(ts),
      });
    }
    return {
      id: str(c.conversation_id) || str(c.id),
      name: str(c.title) || "Untitled chat",
      messages,
      uri: (id) => (id ? `https://chatgpt.com/c/${id}` : undefined),
    };
  });
}

/** Claude: `chat_messages` (or `messages`) with `sender` (or `role`) and `text` (or content blocks). */
export function parseClaude(archive: ArchiveFiles): ParsedArchive {
  return parseAssistant(archive, "claude", (raw) => {
    const c = obj(raw);
    const list = Array.isArray(c.chat_messages)
      ? c.chat_messages
      : Array.isArray(c.messages)
        ? c.messages
        : [];
    const fallback = time(c.created_at);
    const messages: ChatMessage[] = [];
    for (const [i, x] of list.entries()) {
      const m = obj(x);
      const who = str(m.sender) || str(m.role);
      if (!["human", "user", "assistant"].includes(who)) continue;
      const blocks = Array.isArray(m.content) ? m.content : [];
      const text = (
        str(m.text) ||
        blocks
          .map((b) => obj(b))
          .filter((b) => b.type === "text")
          .map((b) => str(b.text))
          .join("\n")
      ).trim();
      if (!text) continue;
      const t = time(m.created_at);
      const ts = Number.isNaN(t) ? fallback : t;
      if (Number.isNaN(ts)) continue;
      messages.push({
        id: str(m.uuid) || `m${i}`,
        ts,
        author: who === "assistant" ? "Claude" : "You",
        text,
        ...utcLabel(ts),
      });
    }
    return {
      id: str(c.uuid),
      name: str(c.name) || "Untitled chat",
      messages,
      uri: (id) => (id ? `https://claude.ai/chat/${id}` : undefined),
    };
  });
}

function parseAssistant(
  archive: ArchiveFiles,
  format: Extract<ArchiveFormat, "chatgpt" | "claude">,
  read: (raw: unknown) => {
    id: string;
    name: string;
    messages: ChatMessage[];
    uri: (id: string) => string | undefined;
  },
): ParsedArchive {
  const result: ParsedArchive = { format, documents: [], messages: 0, warnings: [] };
  const all = conversations(archive);
  if (!all) {
    result.warnings.push("conversations.json is missing or not a JSON array");
    return result;
  }
  for (const [i, raw] of all.entries()) {
    const conv = read(raw);
    if (!conv.messages.length) continue;
    const id = conv.id || `conversation-${i}`;
    result.messages += conv.messages.length;
    result.documents.push(
      ...chatDocuments({
        format,
        archive: archive.name,
        conversationId: id,
        conversationName: conv.name,
        messages: uniqueIds(conv.messages),
        uri: () => conv.uri(conv.id),
      }).map((d) => ({
        ...d,
        // Assistant replies are model output: memory never takes them as things you said (A5).
        meta: { ...d.meta, assistant: format === "chatgpt" ? "ChatGPT" : "Claude" },
      })),
    );
  }
  return result;
}

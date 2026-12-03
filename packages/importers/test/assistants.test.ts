// Roadmap D4 (D-076): ChatGPT and Claude conversation exports, as community parsers document
// them. Synthetic fixtures; recheck against a real export before relying on a new field.
import { describe, expect, it } from "vitest";
import { detectArchive, parseArchive } from "../src/index.ts";
import type { ArchiveFiles } from "../src/types.ts";

const enc = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
const archive = (
  name: string,
  conversations: unknown,
  extra: Record<string, unknown> = {},
): ArchiveFiles => ({
  name,
  files: new Map([
    ["conversations.json", enc(conversations)],
    ...Object.entries(extra).map(([k, v]) => [k, enc(v)] as [string, Uint8Array]),
  ]),
});
const textOf = (a: ArchiveFiles) =>
  parseArchive(a)
    .documents.flatMap((d) =>
      d.body.kind === "text" ? (d.body.units ?? []).map((u) => u.text) : [],
    )
    .join("\n");

/** A conversation with an edited question: the old branch must not be imported. */
const CHATGPT = [
  {
    title: "Trip to Pune",
    create_time: 1764500000.123,
    conversation_id: "abc-123",
    current_node: "a2",
    mapping: {
      root: { id: "root", message: null, parent: null, children: ["sys"] },
      sys: {
        id: "sys",
        parent: "root",
        children: ["u1", "u1b"],
        message: {
          id: "sys",
          author: { role: "system" },
          content: { content_type: "text", parts: [""] },
          create_time: null,
        },
      },
      u1: {
        id: "u1",
        parent: "sys",
        children: ["a1"],
        message: {
          id: "u1",
          author: { role: "user" },
          content: { content_type: "text", parts: ["Old question about Goa"] },
          create_time: 1764500001,
        },
      },
      a1: {
        id: "a1",
        parent: "u1",
        children: [],
        message: {
          id: "a1",
          author: { role: "assistant" },
          content: { content_type: "text", parts: ["Old answer"] },
          create_time: 1764500002,
        },
      },
      u1b: {
        id: "u1b",
        parent: "sys",
        children: ["tool", "a2"],
        message: {
          id: "u1b",
          author: { role: "user" },
          content: { content_type: "text", parts: ["I'm vegetarian. Plan a weekend in Pune."] },
          create_time: 1764500010,
        },
      },
      tool: {
        id: "tool",
        parent: "u1b",
        children: [],
        message: {
          id: "tool",
          author: { role: "tool" },
          content: { content_type: "code", text: "search()" },
          create_time: 1764500011,
        },
      },
      a2: {
        id: "a2",
        parent: "u1b",
        children: [],
        message: {
          id: "a2",
          author: { role: "assistant" },
          content: {
            content_type: "multimodal_text",
            parts: [{ asset_pointer: "file-service://x" }, "Try Vaishali on FC Road."],
          },
          create_time: 1764500020,
        },
      },
    },
  },
];

describe("ChatGPT export", () => {
  it("is detected and follows the branch the user last saw", () => {
    const a = archive("chatgpt-export", CHATGPT);
    expect(detectArchive(a)).toBe("chatgpt");
    const p = parseArchive(a);
    expect(p).toMatchObject({ format: "chatgpt", messages: 2 });
    const text = textOf(a);
    expect(text).toContain("**You**");
    expect(text).toContain("I'm vegetarian. Plan a weekend in Pune.");
    expect(text).toContain("**ChatGPT**");
    expect(text).toContain("Try Vaishali on FC Road.");
    expect(text).not.toMatch(/Old question|Old answer|search\(\)|asset_pointer/);
    const d = p.documents[0];
    expect(d).toMatchObject({
      sourceType: "chat",
      title: "ChatGPT · Trip to Pune · 2025-11",
      uri: "https://chatgpt.com/c/abc-123",
      meta: { assistant: "ChatGPT", conversation: "Trip to Pune" },
    });
  });

  it("without current_node, keeps every message in time order", () => {
    const [c] = CHATGPT as Record<string, unknown>[];
    const a = archive("x", [{ ...c, current_node: undefined }]);
    expect(parseArchive(a).messages).toBe(4);
  });
});

const CLAUDE = [
  {
    uuid: "c-1",
    name: "Thesis outline",
    created_at: "2026-11-02T08:00:00.000Z",
    chat_messages: [
      {
        uuid: "m1",
        sender: "human",
        text: "My thesis is on monsoon forecasting.",
        created_at: "2026-11-02T08:00:05Z",
      },
      {
        uuid: "m2",
        sender: "assistant",
        text: "",
        content: [
          { type: "text", text: "Start with the data chapter." },
          { type: "tool_use", name: "x" },
        ],
        created_at: "2026-11-02T08:00:09Z",
      },
    ],
  },
  // The variant some exports use: `messages` and `role`.
  {
    uuid: "c-2",
    name: "",
    created_at: "2026-11-03T08:00:00Z",
    messages: [{ uuid: "m3", role: "user", text: "Remind me what IMD stands for." }],
  },
];

describe("Claude export", () => {
  it("is detected, reads text blocks and both message layouts", () => {
    const a = archive("claude-export", CLAUDE, { "users.json": [{ uuid: "u" }] });
    expect(detectArchive(a)).toBe("claude");
    const p = parseArchive(a);
    expect(p.messages).toBe(3);
    const text = textOf(a);
    expect(text).toContain("**You** (08:00 UTC): My thesis is on monsoon forecasting.");
    expect(text).toContain("**Claude** (08:00 UTC): Start with the data chapter.");
    expect(text).toContain("Remind me what IMD stands for.");
    expect(p.documents.map((d) => d.title)).toEqual([
      "Claude · Thesis outline · 2026-11",
      "Claude · Untitled chat · 2026-11",
    ]);
    expect(p.documents[0]?.uri).toBe("https://claude.ai/chat/c-1");
  });

  it("an empty or unknown conversations.json is not mistaken for either", () => {
    expect(() => detectArchive(archive("x", []))).toThrow(/Not a recognized export/);
    expect(() => detectArchive(archive("x", [{ foo: 1 }]))).toThrow(/Not a recognized export/);
  });
});

// Roadmap D6 (D-075): commitments from mail threads and chat exports through the same verified
// extraction as meetings; the user's own lines count as "me"; off unless the user turns it on.
import { describe, expect, it } from "vitest";
import { addAliases, userEntityId } from "../src/entities/entities.ts";
import {
  type Job,
  listCommitments,
  maybeQueueDocumentUnderstanding,
  messageSegments,
  understandDocument,
  upsertDocument,
} from "../src/index.ts";
import { memoryDb } from "./helpers.ts";
import { fakeProviders, harness } from "./router-helpers.ts";

const EMAIL = [
  "From Dana Lee <dana@acme.example> to Sam Rivera <sam@me.example> on 2026-11-30 09:12",
  "Hi Sam, thanks for the call. I'll send the signed contract by Friday.",
  "From Sam Rivera <sam@me.example> to Dana Lee <dana@acme.example> on 2026-11-30 10:40",
  "Great. I will share the onboarding plan with your team on Monday.",
].join("\n\n");
const CHAT = [
  "**Priya** (09:01): can someone book the room for Thursday?",
  "**Sam Rivera** (09:03): I'll book it today.",
].join("\n");

function seed(
  db: ReturnType<typeof memoryDb>,
  sourceType: "email" | "chat" | "markdown",
  text: string,
) {
  return upsertDocument(db, {
    parsed: {
      title: sourceType === "chat" ? "Team chat" : "Re: contract",
      sourceType,
      text,
      units: [
        {
          anchor: sourceType === "email" ? { kind: "message", messageId: "m1" } : { kind: "text" },
          start: 0,
          end: text.length,
          blocks: [{ type: "para", start: 0, end: text.length }],
        },
      ],
    },
    externalId: `${sourceType}-1`,
  }).documentId;
}

const job = (documentId: string) =>
  ({
    id: "job1",
    type: "understand_document",
    payload: { documentId },
    status: "running",
    priority: 0,
    heavy: true,
    attempts: 1,
    maxAttempts: 2,
    runAfter: 0,
    lastError: null,
  }) as Job;

describe("commitments from mail and chats", () => {
  it("labels the user's own messages You and other senders by name", () => {
    const db = memoryDb();
    addAliases(db, userEntityId(db), ["Sam Rivera"]);
    const { segs } = messageSegments(db, seed(db, "email", EMAIL));
    expect(segs.map((s) => [s.speakerLabel, s.channel])).toEqual([
      ["Dana Lee", "system"],
      ["You", "mic"],
    ]);
    const chat = messageSegments(db, seed(db, "chat", CHAT)).segs;
    expect(chat.map((s) => [s.speakerLabel, s.text])).toEqual([
      ["Priya", "can someone book the room for Thursday?"],
      ["You", "I'll book it today."],
    ]);
  });

  it("stores verified commitments with owners, citing the message chunk", async () => {
    const db = memoryDb();
    const me = userEntityId(db);
    addAliases(db, me, ["Sam Rivera"]);
    const doc = seed(db, "email", EMAIL);
    const models = fakeProviders(() => ({
      notes: "",
      commitments: [
        {
          text: "Send the signed contract",
          owner: "Dana Lee",
          counterparty: "me",
          deadline: "by Friday",
          evidenceQuote: "I'll send the signed contract by Friday",
          segmentRef: "s1",
          confidence: 0.9,
        },
        {
          text: "Share the onboarding plan",
          owner: "me",
          counterparty: "Dana Lee",
          deadline: "on Monday",
          evidenceQuote: "I will share the onboarding plan with your team",
          segmentRef: "s2",
          confidence: 0.9,
        },
        {
          text: "Made up",
          owner: "me",
          counterparty: null,
          deadline: null,
          evidenceQuote: "words that are not in the thread",
          segmentRef: "s2",
          confidence: 0.5,
        },
      ],
      decisions: [],
      entities: [],
    }));
    const h = harness(db, models.fetch);
    h.settings.localOnly = true;
    const r = await understandDocument({ db, router: h.router }, job(doc));
    expect(r).toMatchObject({ commitments: 2, dropped: 1 });
    const items = listCommitments(db, {});
    const byText = Object.fromEntries(items.map((c) => [c.text, c]));
    expect(byText["Share the onboarding plan"]?.ownerEntityId).toBe(me);
    expect(byText["Send the signed contract"]?.ownerName).toBe("Dana Lee");
    expect(byText["Send the signed contract"]?.counterpartyName).not.toBeNull();
    const chunk = db.prepare("select id from chunks where document_id = ?").get(doc) as {
      id: string;
    };
    expect(items.every((c) => c.chunkId === chunk.id)).toBe(true);
    expect(items.every((c) => c.anchor.kind === "message")).toBe(true);
    // Who owes whom (D6): what I owe, and what is owed to me.
    expect(listCommitments(db, { direction: "mine" }).map((c) => c.text)).toEqual([
      "Share the onboarding plan",
    ]);
    expect(listCommitments(db, { direction: "owed" }).map((c) => c.text)).toEqual([
      "Send the signed contract",
    ]);
  });

  it("is queued only when turned on, and only for mail and chats", () => {
    const db = memoryDb();
    const email = seed(db, "email", EMAIL);
    const note = seed(db, "markdown", "I'll write the report.");
    expect(
      maybeQueueDocumentUnderstanding(db, { understanding: { messages: false } }, email),
    ).toBeNull();
    expect(
      maybeQueueDocumentUnderstanding(db, { understanding: { messages: true } }, note),
    ).toBeNull();
    expect(
      maybeQueueDocumentUnderstanding(db, { understanding: { messages: true } }, email),
    ).toMatch(/^[0-9A-Z]{26}$/);
  });
});

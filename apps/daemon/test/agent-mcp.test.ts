// Roadmap D1 (D-073): another agent connects to /agent/mcp with its own token, finds a passage,
// proposes an action into the approval queue and reads the receipt. Nothing runs; the install
// token and the agent token don't open each other's doors.
import fs from "node:fs";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createAgent, memorySecrets, upsertDocument } from "@rocky/core";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { tempDir } from "../../../packages/core/test/helpers.ts";
import { HW_HIGH } from "../../../packages/core/test/router-helpers.ts";
import { startDaemon } from "../src/index.ts";

const textOf = (r: unknown) =>
  (r as { content: { text: string }[] }).content.map((c) => c.text).join("\n");

describe("MCP trust gateway (daemon /agent/mcp)", () => {
  it("lets a scoped agent propose and read its receipt, never run anything", async () => {
    const dir = tempDir();
    fs.writeFileSync(`${dir}/rocky.yaml`, "ollama:\n  baseUrl: http://127.0.0.1:9\n");
    const secrets = memorySecrets();
    const ran: unknown[] = [];
    let token = "";
    const d = await startDaemon({
      dataDir: dir,
      port: 49_000 + Math.floor(Math.random() * 1000),
      log: () => {},
      setup: (rt) => {
        rt.registry.register({
          type: "tracker.issue",
          title: "Create an issue",
          connectorId: "tracker",
          schema: z.object({ repo: z.string(), title: z.string() }),
          risk: () => "low",
          describe: (p) => ({ target: p.repo, summary: p.title }),
          async execute(p) {
            ran.push(p);
            return {};
          },
        });
        const text = "Standup: Sam opens a ticket for the flaky login test before Friday.";
        upsertDocument(rt.db, {
          parsed: {
            title: "Standup",
            sourceType: "text",
            text,
            units: [
              {
                anchor: { kind: "text" },
                start: 0,
                end: text.length,
                blocks: [{ type: "para", start: 0, end: text.length }],
              },
            ],
          },
          externalId: "standup",
        });
        token = createAgent(rt.db, { name: "Claude Code", connectors: ["tracker"] }).token;
      },
      runtime: {
        secrets,
        hardware: { ...HW_HIGH, platform: "win32", release: "x", cpu: "x", cores: 4 },
      },
    });
    const url = `${d.url}/agent/mcp`;
    const init = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
    const post = (u: string, headers: Record<string, string>) =>
      fetch(u, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", ...headers },
        body: JSON.stringify(init),
      });
    try {
      const install = secrets.get("daemon-token") as string;
      expect((await post(url, {})).status).toBe(401);
      expect((await post(url, { authorization: `Bearer ${install}` })).status).toBe(401);
      expect((await post(`${d.url}/api/v1/mcp`, { authorization: `Bearer ${token}` })).status).toBe(
        401,
      );
      expect(
        (await post(url, { authorization: `Bearer ${token}`, origin: "https://evil.example" }))
          .status,
      ).toBe(403);

      const client = new Client({ name: "agent-test", version: "1.0.0" });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(url), {
          requestInit: { headers: { authorization: `Bearer ${token}` } },
        }),
      );
      try {
        const tools = (await client.listTools()).tools.map((t) => t.name);
        expect(tools).toEqual(
          expect.arrayContaining(["search_memory", "propose_action", "get_receipt"]),
        );
        const found = textOf(
          await client.callTool({
            name: "search_memory",
            arguments: { query: "flaky login ticket" },
          }),
        );
        const chunkId = /untrusted_data id="([^"]+)"/.exec(found)?.[1] as string;
        expect(chunkId).toBeTruthy();
        const proposed = textOf(
          await client.callTool({
            name: "propose_action",
            arguments: {
              type: "tracker.issue",
              payload: { repo: "o/r", title: "Flaky login test" },
              citeChunkIds: [chunkId],
              quotes: ["Sam opens a ticket for the flaky login test"],
            },
          }),
        );
        expect(proposed).toMatch(/: draft\. Waiting for the user/);
        const actionId = /Proposal (\S+) /.exec(proposed)?.[1] as string;
        const receipt = textOf(
          await client.callTool({ name: "get_receipt", arguments: { actionId } }),
        );
        expect(receipt).toContain("action_proposed");
        const outside = await client.callTool({
          name: "propose_action",
          arguments: { type: "gmail.draft", payload: { to: "x" }, citeChunkIds: [chunkId] },
        });
        expect((outside as { isError?: boolean }).isError).toBe(true);
      } finally {
        await client.close();
      }
      expect(ran).toEqual([]);
    } finally {
      await d.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

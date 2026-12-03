#!/usr/bin/env node
import { Command } from "commander";
import { briefCommand, routinesCommand } from "./assistant.ts";
import { daemonBackground, daemonInstallCommand } from "./autostart.ts";
import {
  askCommand,
  auditVerifyCommand,
  daemonCommand,
  evalCommand,
  importCommand,
  ingestCommand,
  openCommand,
  secretsCommand,
  watchCommand,
} from "./commands.ts";
import { connectorsCommand } from "./connectors.ts";
import { doctorCommand } from "./doctor.ts";
import { notebooksCommand } from "./notebooks.ts";

const program = new Command()
  .name("rocky")
  .description("Local-first AI assistant with verified, cited answers.")
  .option("--data-dir <path>", "data directory (overrides ROCKY_DATA_DIR)");

program
  .command("doctor")
  .description(
    "check this machine: OS, RAM, GPU, Ollama, whisper, ffmpeg, sqlite-vec, disk, keychain",
  )
  .option("--json", "print the report as JSON")
  .option("--fix", "download the pinned whisper-cli, model and ffmpeg into the data dir")
  .option("--bench", "measure transcription speed on this CPU")
  .action(async (opts: { json?: boolean; fix?: boolean; bench?: boolean }) => {
    const { dataDir } = program.opts<{ dataDir?: string }>();
    process.exitCode = await doctorCommand({ ...opts, dataDir });
  });

const dataDir = () => program.opts<{ dataDir?: string }>().dataDir;

program
  .command("ingest")
  .description("import a file or folder into memory and embed it")
  .argument("<path>", "file or folder")
  .action(async (target: string) => {
    process.exitCode = await ingestCommand(target, { dataDir: dataDir() });
  });

program
  .command("import")
  .description(
    "import a recording (transcribe and extract) or a chat export (WhatsApp, Discord, Instagram, X, LinkedIn)",
  )
  .argument(
    "<file>",
    "audio/video (mp3, m4a, mp4, …), or an export: .zip, folder, chat .txt, tweets.js, messages.csv",
  )
  .option("--kind <kind>", "recordings: lecture or meeting", "lecture")
  .option("--title <title>", "recordings: title (default: the file name)")
  .option("--no-wait", "recordings: only queue it; the running daemon does the work")
  .option(
    "--format <format>",
    "exports: whatsapp, discord, instagram, x or linkedin (default: detect)",
  )
  .action(
    async (
      file: string,
      opts: { kind: string; title?: string; wait: boolean; format?: string },
    ) => {
      process.exitCode = await importCommand(file, { ...opts, dataDir: dataDir() });
    },
  );

program
  .command("ask")
  .description("ask a question; answers cite your sources or say not found")
  .argument("<question...>", "the question")
  .option("--local-only", "keep every model call on this machine")
  .option("--show-flagged", "also show sentences that failed verification")
  .option("--json", "print the full result as JSON")
  .action(
    async (
      words: string[],
      opts: { localOnly?: boolean; showFlagged?: boolean; json?: boolean },
    ) => {
      process.exitCode = await askCommand(words.join(" "), { ...opts, dataDir: dataDir() });
    },
  );

program
  .command("eval")
  .description("run an eval set (evals/<set>) and check the Phase 1 gates")
  .option("--set <name>", "eval set: public, adversarial, multilingual or private", "public")
  .option("--local-only", "run every model call locally")
  .option("--fresh", "rebuild the eval database from the corpus")
  .option("--limit <n>", "only run the first n questions")
  .option("--json", "print the full report as JSON")
  .action(
    async (opts: {
      set: string;
      localOnly?: boolean;
      fresh?: boolean;
      limit?: string;
      json?: boolean;
    }) => {
      process.exitCode = await evalCommand({ ...opts, dataDir: dataDir() });
    },
  );

program
  .command("daemon")
  .description(
    "run the local daemon (API, background jobs, connectors, web UI) on 127.0.0.1; 'install' starts it at sign-in",
  )
  .argument("[action]", "install | uninstall (start at sign-in: Windows, macOS, Linux)")
  .option("--port <n>", "port (default from rocky.yaml, 7337)")
  .option(
    "--background",
    "start detached with no console window, logging to <data>/logs/daemon.log",
  )
  .action(async (action: string | undefined, opts: { port?: string; background?: boolean }) => {
    if (action === "install" || action === "uninstall")
      process.exitCode = await daemonInstallCommand({
        dataDir: dataDir(),
        uninstall: action === "uninstall",
      });
    else if (action) {
      console.error(
        `Unknown action "${action}". Use: rocky daemon [install|uninstall] [--background]`,
      );
      process.exitCode = 1;
    } else if (opts.background)
      process.exitCode = await daemonBackground({ ...opts, dataDir: dataDir() });
    else process.exitCode = await daemonCommand({ ...opts, dataDir: dataDir() });
  });

program
  .command("brief")
  .description(
    "a cited brief before a meeting (calendar event id) or a class (notebook id or name)",
  )
  .argument("<subject>", "calendar event document id, or notebook id or name")
  .action(async (subject: string) => {
    process.exitCode = await briefCommand(subject, { dataDir: dataDir() });
  });

program
  .command("routines")
  .description(
    "scheduled, cited summaries: list, run one now, export as a file, check routine files",
  )
  .argument("<action>", "list | run | export | check")
  .argument("[routine]", "with run or export: routine id or name")
  .argument("[folder]", "with export: where to write it (default: the routines folder)")
  .action(async (action: string, routine: string | undefined, folder: string | undefined) => {
    process.exitCode = await routinesCommand(action, routine, {
      dataDir: dataDir(),
      ...(folder ? { folder } : {}),
    });
  });

program
  .command("notebooks")
  .description("course notebooks: list, create, add-source, export (Anki or Markdown)")
  .argument("<action>", "list | create | add-source | export")
  .argument("[args...]", "name, or notebook id (and document id)")
  .option(
    "--title-match <codes>",
    "with create: titles containing these course codes, comma-separated",
  )
  .option("--drive-folder <ids>", "with create: Google Drive folder ids (recursive)")
  .option("--notion-page <ids>", "with create: Notion page ids (with sub-pages)")
  .option("--format <anki|md>", "with export", "anki")
  .option("--out <file>", "with export: write to a file instead of stdout")
  .action(
    async (
      action: string,
      args: string[],
      opts: {
        titleMatch?: string;
        driveFolder?: string;
        notionPage?: string;
        format?: string;
        out?: string;
      },
    ) => {
      process.exitCode = await notebooksCommand(action, args, { ...opts, dataDir: dataDir() });
    },
  );

program
  .command("connectors")
  .description(
    "set up and sync connectors: list, catalog, add, secret, google-client, connect, test, sync, remove",
  )
  .argument(
    "<action>",
    "list | catalog | add | secret | google-client | connect | test | sync | remove",
  )
  .argument("[args...]", "kind or id, then a secret name or file")
  .option("--repos <list>", "GitHub repositories, comma-separated owner/name")
  .option("--config <json>", "connector settings as JSON")
  .option("--purge", "with remove: also delete everything it synced")
  .option("--json", "with list: print JSON")
  .action(
    async (
      action: string,
      args: string[],
      opts: { repos?: string; config?: string; purge?: boolean; json?: boolean },
    ) => {
      process.exitCode = await connectorsCommand(action, args, { ...opts, dataDir: dataDir() });
    },
  );

program
  .command("actions")
  .description(
    "the approval queue: list, show, approve (binds to the payload shown), reject, revoke, run",
  )
  .argument("<action>", "list | show | approve | reject | revoke | run")
  .argument("[id]", "action id (or its first 6+ characters)")
  .option(
    "--status <status>",
    "with list: draft, approved, rejected, executing, executed or failed",
  )
  .option("--yes", "with approve: approve the payload shown without asking (headless)")
  .option(
    "--ack-sources",
    "with approve: confirm you checked the sources of an action drafted from external text",
  )
  .option("--json", "print JSON")
  .action(
    async (
      action: string,
      id: string | undefined,
      opts: { status?: string; yes?: boolean; json?: boolean },
    ) => {
      const { actionsCommand } = await import("./actions.ts");
      process.exitCode = await actionsCommand(action, id, { ...opts, dataDir: dataDir() });
    },
  );

program
  .command("sync")
  .description("sync every connector now, or one (same as `rocky connectors sync`)")
  .argument("[connector]", "connector id")
  .action(async (connector: string | undefined) => {
    process.exitCode = await connectorsCommand("sync", connector ? [connector] : [], {
      dataDir: dataDir(),
    });
  });

program
  .command("study")
  .description("review due flashcards in the terminal, or take a quiz (--quiz)")
  .argument("[notebook]", "notebook id or name (default: all notebooks)")
  .option("--quiz", "a graded quiz from the notebook's sources instead of card review")
  .option("--questions <n>", "with --quiz: how many questions", "5")
  .option("--difficulty <level>", "with --quiz: easy, medium or hard", "medium")
  .action(
    async (
      notebook: string | undefined,
      opts: { quiz?: boolean; questions?: string; difficulty?: string },
    ) => {
      const { studyCommand } = await import("./study.ts");
      process.exitCode = await studyCommand(notebook, { ...opts, dataDir: dataDir() });
    },
  );

program
  .command("record")
  .description(
    "record a microphone until Ctrl+C, then transcribe and extract (tab or system audio: use the web UI)",
  )
  .option("--consent", "confirm everyone being recorded knows, and recording is lawful here")
  .option("--kind <kind>", "lecture or meeting", "lecture")
  .option("--title <title>", "title (default: kind and start time)")
  .option("--device <name>", "microphone (see --list-devices)")
  .option("--list-devices", "list microphones and exit")
  .option("--minutes <n>", "stop after n minutes")
  .option("--no-wait", "only queue the transcription; the running daemon does the work")
  .action(
    async (opts: {
      consent?: boolean;
      kind?: string;
      title?: string;
      device?: string;
      listDevices?: boolean;
      minutes?: string;
      wait?: boolean;
    }) => {
      const { recordCommand } = await import("./record.ts");
      process.exitCode = await recordCommand({ ...opts, dataDir: dataDir() });
    },
  );

program
  .command("templates")
  .description("template packs (editable Markdown/YAML): list, or eject one to customize it")
  .argument("<action>", "list | eject")
  .argument("[pack]", "with eject: student, founder-ops or product-eng")
  .option("--force", "with eject: overwrite files you already edited")
  .action(async (action: string, pack: string | undefined, opts: { force?: boolean }) => {
    const { templatesCommand } = await import("./templates.ts");
    process.exitCode = templatesCommand(action, pack, { ...opts, dataDir: dataDir() });
  });

program
  .command("db")
  .description(
    "store tools: encryption status, encrypt the store (SQLCipher, opt-in), or roll the schema back",
  )
  .argument("<action>", "status | encrypt | rollback")
  .option("--yes", "with encrypt or rollback: skip the confirmation")
  .option("--to <version>", "with rollback: the schema version to go back to")
  .action(async (action: string, opts: { yes?: boolean; to?: string }) => {
    const { dbCommand } = await import("./db.ts");
    process.exitCode = await dbCommand(action, { ...opts, dataDir: dataDir() });
  });

program
  .command("memory")
  .description("what Rocky remembers, as plain Markdown files: list, or export them")
  .argument("<action>", "list | export")
  .argument("[folder]", "with export: where to copy the files")
  .action(async (action: string, folder: string | undefined) => {
    const { memoryCommand } = await import("./memory.ts");
    process.exitCode = memoryCommand(action, folder, { dataDir: dataDir() });
  });

program
  .command("sample")
  .description("a small fictional workspace to try Rocky before importing anything")
  .argument("<action>", "load | remove | tour")
  .action(async (action: string) => {
    const { sampleCommand } = await import("./sample.ts");
    process.exitCode = await sampleCommand(action, { dataDir: dataDir() });
  });

program
  .command("models")
  .description("local models: what fits this machine, measured speed, and which to use")
  .argument("[action]", "list (default) | bench | use")
  .option("--small <name>", "with use or bench: the small model (checks, tags)")
  .option("--medium <name>", "with use or bench: the model that writes answers")
  .option("--json", "with list: print JSON")
  .action(
    async (
      action: string | undefined,
      opts: { small?: string; medium?: string; json?: boolean },
    ) => {
      const { modelsCommand } = await import("./models.ts");
      process.exitCode = await modelsCommand(action, { ...opts, dataDir: dataDir() });
    },
  );

program
  .command("rules")
  .description("approval rules and time-bound grants: list, preview, add, revoke")
  .argument("<action>", "list | preview | add | revoke")
  .argument("[id]", "with revoke: the rule id")
  .option("--json <rule>", "with preview or add: the rule as JSON")
  .option("--yes", "with add: save without asking")
  .action(
    async (action: string, id: string | undefined, opts: { json?: string; yes?: boolean }) => {
      const { rulesCommand } = await import("./rules.ts");
      process.exitCode = await rulesCommand(action, id, { ...opts, dataDir: dataDir() });
    },
  );

program
  .command("mcp")
  .description(
    "MCP server with read-only memory tools over stdio (claude mcp add rocky -- rocky mcp)",
  )
  .option("--http", "print the daemon's Streamable HTTP endpoint instead")
  .option("--show-token", "with --http: also print the install token for the client header")
  .action(async (opts: { http?: boolean; showToken?: boolean }) => {
    const { mcpCommand } = await import("./mcp.ts");
    const code = await mcpCommand({ ...opts, dataDir: dataDir() });
    process.exit(code);
  });

program
  .command("open")
  .description("print a one-time sign-in link for the web UI")
  .action(async () => {
    process.exitCode = await openCommand({ dataDir: dataDir() });
  });

program
  .command("agents")
  .description("other agents that may propose actions through MCP: add, list, revoke")
  .argument("<action>", "add | list | revoke")
  .argument("[nameOrId]", "with add: a name; with revoke: the agent id")
  .option("--connectors <ids>", "with add: connectors it may propose for, comma-separated")
  .option("--classes <classes>", "with add: write (default), send, spend, delete")
  .action(
    async (
      action: string,
      arg: string | undefined,
      opts: { connectors?: string; classes?: string },
    ) => {
      const { agentsCommand } = await import("./agents.ts");
      process.exitCode = await agentsCommand(action, arg, { ...opts, dataDir: dataDir() });
    },
  );

const auditCmd = program.command("audit").description("audit log tools");
auditCmd
  .command("verify")
  .description("recompute the audit hash chain and report the first broken entry")
  .option("--file <export>", "check an exported chain (rocky audit export) instead of the store")
  .option("--json", "print the result as JSON")
  .action(async (opts: { json?: boolean; file?: string }) => {
    if (opts.file) {
      const { verifyExportFile } = await import("./audit.ts");
      process.exitCode = verifyExportFile(opts.file, Boolean(opts.json));
      return;
    }
    process.exitCode = await auditVerifyCommand({ ...opts, dataDir: dataDir() });
  });
auditCmd
  .command("export")
  .description("write the hash chain as JSON anyone can check with `rocky audit verify --file`")
  .option("--out <file>", "write to a file instead of stdout")
  .option("--payloads", "include payload bodies (they may hold personal data)")
  .option("--from <seq>", "start at this entry")
  .action(async (opts: { out?: string; payloads?: boolean; from?: string }) => {
    const { auditCommand } = await import("./audit.ts");
    process.exitCode = await auditCommand("export", undefined, { ...opts, dataDir: dataDir() });
  });
auditCmd
  .command("evidence")
  .description("one action's evidence pack: sources, payload, approver, time, result, audit rows")
  .argument("<id>", "action id (or its first 6+ characters)")
  .option("--html", "a printable page (save it as PDF from a browser) instead of JSON")
  .option("--out <file>", "write to a file instead of stdout")
  .action(async (id: string, opts: { html?: boolean; out?: string }) => {
    const { auditCommand } = await import("./audit.ts");
    process.exitCode = await auditCommand("evidence", id, { ...opts, dataDir: dataDir() });
  });
auditCmd
  .command("anchor")
  .description("commit the chain head into a git repository you own (Rocky never pushes)")
  .option("--repo <dir>", "the repository (default: audit.anchorRepo in rocky.yaml)")
  .action(async (opts: { repo?: string }) => {
    const { auditCommand } = await import("./audit.ts");
    process.exitCode = await auditCommand("anchor", undefined, { ...opts, dataDir: dataDir() });
  });

const secretsCmd = program
  .command("secrets")
  .description("API keys in the OS keychain (never shown, never in files)");
secretsCmd
  .command("set")
  .argument("<name>", "anthropic, google or openai_compatible")
  .description("store a key (typed hidden, or piped on stdin)")
  .action(async (name: string) => {
    process.exitCode = await secretsCommand("set", name);
  });
secretsCmd.command("list").action(async () => {
  process.exitCode = await secretsCommand("list", undefined);
});
secretsCmd
  .command("delete")
  .argument("<name>")
  .action(async (name: string) => {
    process.exitCode = await secretsCommand("delete", name);
  });

const watchCmd = program
  .command("watch")
  .description("folders whose files are imported automatically");
watchCmd
  .command("add")
  .argument("<folder>", "folder to watch")
  .option("--no-recursive", "only the top level, not subfolders")
  .action(async (folder: string, opts: { recursive: boolean }) => {
    process.exitCode = await watchCommand("add", folder, { ...opts, dataDir: dataDir() });
  });
watchCmd.command("list").action(async () => {
  process.exitCode = await watchCommand("list", undefined, { dataDir: dataDir() });
});
watchCmd
  .command("remove")
  .argument("<folder>", "watched folder path or id")
  .action(async (folder: string) => {
    process.exitCode = await watchCommand("remove", folder, { dataDir: dataDir() });
  });

// Always Node-style argv: under the desktop app (ELECTRON_RUN_AS_NODE) commander would otherwise
// guess an Electron app layout and read the script path as a command.
await program.parseAsync(process.argv, { from: "node" });

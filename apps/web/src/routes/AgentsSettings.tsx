import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy } from "lucide-react";
import { useState } from "react";
import { type AgentClass, agents, api, type McpAgentView, onAnotherDevice } from "../api.ts";
import {
  Banner,
  Button,
  Card,
  Checkbox,
  EmptyState,
  ErrorState,
  Input,
  Modal,
  Skeleton,
  useToast,
} from "../ui/index.tsx";

const CLASSES: { value: AgentClass; label: string; note?: string }[] = [
  { value: "write", label: "Create and change (issues, pages, drafts)" },
  { value: "send", label: "Send (invites with guests)", note: "riskier" },
  { value: "delete", label: "Delete", note: "riskier" },
  { value: "spend", label: "Spend", note: "riskier" },
];

const when = (ms: number | null) =>
  ms === null
    ? "never"
    : new Date(ms).toLocaleString(undefined, {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      });

/**
 * Settings › Other agents (roadmap D1, D-073). Another agent (Claude Code, an open-source agent)
 * can search Rocky and propose actions into Approvals. Each one gets its own token, limited to the
 * tools and kinds of change picked here. Nothing it proposes runs until you approve the payload.
 */
export function AgentsSettings() {
  const qc = useQueryClient();
  const toast = useToast();
  const list = useQuery({ queryKey: ["agents"], queryFn: agents.list });
  const tools = useQuery({ queryKey: ["connectors"], queryFn: api.connectors });
  const kinds = [...new Set((tools.data?.connectors ?? []).map((c) => c.kind))].sort();
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [classes, setClasses] = useState<Set<AgentClass>>(new Set(["write"]));
  const [created, setCreated] = useState<{ agent: McpAgentView; token: string } | null>(null);
  const [revoking, setRevoking] = useState<McpAgentView | null>(null);
  const add = useMutation({
    mutationFn: () =>
      agents.create({ name: name.trim(), connectors: [...picked], actionClasses: [...classes] }),
    onSuccess: (r) => {
      setCreated(r);
      setName("");
      setPicked(new Set());
      setClasses(new Set(["write"]));
      void qc.invalidateQueries({ queryKey: ["agents"] });
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => agents.revoke(id),
    onSuccess: (a) => {
      setRevoking(null);
      void qc.invalidateQueries({ queryKey: ["agents"] });
      toast({ text: `${a.name} can no longer reach Rocky. Its proposals stay in Approvals.` });
    },
  });
  const toggle = <T,>(set: Set<T>, v: T, on: boolean) => {
    const n = new Set(set);
    if (on) n.add(v);
    else n.delete(v);
    return n;
  };
  const command = created
    ? `claude mcp add --transport http rocky-agent ${location.protocol}//127.0.0.1:${location.port || "7337"}/agent/mcp --header "Authorization: Bearer ${created.token}"`
    : "";
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast({ text: "Copied." });
    } catch {
      toast({ text: "Couldn't copy. Your browser blocked the clipboard." });
    }
  };

  if (onAnotherDevice())
    return (
      <Banner tone="info" title="Manage agents on the computer Rocky runs on.">
        Agent tokens are made and revoked there, never from a phone.
      </Banner>
    );
  if (list.isPending) return <Skeleton rows={3} />;
  if (list.isError)
    return (
      <ErrorState
        title="Couldn't read the agents."
        happened={list.error.message}
        rockyDid="Nothing was changed."
        fix={<Button onClick={() => void list.refetch()}>Retry</Button>}
      />
    );

  const all = list.data.agents;
  return (
    <>
      <p className="rk-muted" style={{ margin: 0, maxWidth: "72ch" }}>
        Other agents can search your memory and propose actions. Every proposal waits in Approvals
        with a "drafted by another agent" warning; nothing runs until you approve its exact payload,
        and no rule can approve it for you.
      </p>
      {all.length === 0 ? (
        <EmptyState headline="No agents can propose yet.">
          Add one below to let it put proposals in Approvals.
        </EmptyState>
      ) : (
        <ul className="rk-agents">
          {all.map((a) => (
            <li key={a.id} className="rk-agents__row">
              <div>
                <strong>{a.name}</strong>
                {a.revokedAt !== null && <span className="rk-chip rk-chip--neutral">Revoked</span>}
                <div className="rk-small rk-muted">
                  May propose {a.actionClasses.join(", ")} for {a.connectors.join(", ")} · last used{" "}
                  {when(a.lastUsedAt)}
                </div>
              </div>
              {a.revokedAt === null && (
                <Button variant="tertiary" dense onClick={() => setRevoking(a)}>
                  Revoke
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <Card>
        <h3 className="rk-h3">Add an agent</h3>
        <form
          className="rk-agents__form"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate();
          }}
        >
          <Input
            label="Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Claude Code"
          />
          <fieldset className="rk-agents__set">
            <legend>Tools it may propose for</legend>
            {kinds.length === 0 && (
              <p className="rk-small rk-muted" style={{ margin: 0 }}>
                Connect a tool in Integrations first.
              </p>
            )}
            {kinds.map((k) => (
              <Checkbox
                key={k}
                label={k}
                checked={picked.has(k)}
                onChange={(on) => setPicked((s) => toggle(s, k, on))}
              />
            ))}
          </fieldset>
          <fieldset className="rk-agents__set">
            <legend>Kinds of change</legend>
            {CLASSES.map((c) => (
              <Checkbox
                key={c.value}
                label={c.note ? `${c.label} (${c.note})` : c.label}
                checked={classes.has(c.value)}
                onChange={(on) => setClasses((s) => toggle(s, c.value, on))}
              />
            ))}
          </fieldset>
          {add.error && (
            <p role="alert" className="rk-small" style={{ margin: 0 }}>
              {add.error.message}
            </p>
          )}
          <Button
            type="submit"
            variant="primary"
            disabled={!name.trim() || picked.size === 0 || classes.size === 0}
            loading={add.isPending && "Adding…"}
          >
            Add agent
          </Button>
        </form>
      </Card>

      <Modal
        open={created !== null}
        onClose={() => setCreated(null)}
        title={`${created?.agent.name ?? "Agent"} can now propose`}
        actions={
          <Button variant="primary" onClick={() => setCreated(null)}>
            Done
          </Button>
        }
      >
        <p style={{ margin: 0 }}>This token is shown once. Rocky keeps only a fingerprint of it.</p>
        <pre className="rk-mono rk-agents__token">{created?.token}</pre>
        <Button
          icon={<Copy size={16} strokeWidth={1.5} aria-hidden />}
          onClick={() => void copy(created?.token ?? "")}
        >
          Copy token
        </Button>
        <p className="rk-small" style={{ margin: 0 }}>
          For Claude Code, run this in a terminal while Rocky is running:
        </p>
        <pre className="rk-mono rk-agents__token">{command}</pre>
        <Button onClick={() => void copy(command)}>Copy command</Button>
      </Modal>
      <Modal
        open={revoking !== null}
        onClose={() => setRevoking(null)}
        title={`Revoke ${revoking?.name ?? "agent"}?`}
        actions={
          <>
            <Button variant="tertiary" onClick={() => setRevoking(null)}>
              Keep it
            </Button>
            <Button
              variant="danger"
              loading={revoke.isPending && "Revoking…"}
              onClick={() => revoking && revoke.mutate(revoking.id)}
            >
              Revoke
            </Button>
          </>
        }
      >
        <p style={{ margin: 0 }}>
          Its token stops working at once. What it already proposed stays in Approvals for you to
          approve or deny.
        </p>
      </Modal>
    </>
  );
}

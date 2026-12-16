import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AgentStore, canonical, hash } from "@omp-ui/core/agents/store";
import type { AgentGrant, AgentIntent, AgentResource, GrantInput } from "@omp-ui/core/agents/types";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentSources, eventResourceId } from "./sources";

const actor = { kind: "operator", id: "operator" } as const;
const hostId = randomUUID();
const signal = new AbortController().signal;
let root: string, project: string, agentId: string;
let store: AgentStore, sources: AgentSources;
let env: NodeJS.ProcessEnv, projects: string[];

function submit(intent: AgentIntent, expectedRevision: number) {
  const target = intent.kind === "create" ? null : { hostId, agentId };
  const r = store.apply(actor, { intent, target, expectedRevision, requestId: randomUUID() }, Date.now());
  if (r.status !== "accepted") throw new Error(String(r.reason));
  return r.id;
}

function select(...entries: unknown[]) {
  env.OMP_UI_AGENT_SOURCES = JSON.stringify(entries);
  return sources.list();
}

function grant(resource: AgentResource, effect: GrantInput["effect"] = "allow", expiresAt: number | null = null): AgentGrant {
  const { id: resourceId, fields, source } = resource;
  const input: GrantInput = { resourceId, fields, source, verb: "read", effect, expiresAt };
  const revision = store.db.prepare("SELECT revision FROM agents WHERE id=?").get(agentId)!.revision;
  const id = submit({ kind: "grant", grant: input }, Number(revision));
  return { ...input, id, actor, agentId, revision: 1, revokedAt: null };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2026, 0, 1));
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "sources-fixture-")));
  project = join(root, "work");
  mkdirSync(project);
  store = new AgentStore({ registryDir: root, hostId });
  agentId = submit({ kind: "create", name: "Test", purpose: "Test", avatar: "", modelId: null, timeZone: "UTC" }, 0);
  env = {};
  projects = [project];
  sources = new AgentSources({ store, env, projects: () => projects });
});
afterEach(() => {
  vi.useRealTimers();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

it("never discovers ambient sources; rejects unknown, unregistered and unsafe selections without publishing private paths", () => {
  const none = new AgentSources({ store, env: { HOME: root, PI_CODING_AGENT_DIR: project }, projects: () => { throw Error("scanned"); } });
  expect(none.list()).toEqual([]);
  env.OMP_UI_AGENT_SOURCES = "[invalid";
  expect(sources.list()).toEqual([]);
  const entry = { source: "project", label: "Example", project, path: "sample.txt" };
  const selections = select(entry, { ...entry, project: root }, { ...entry, url: "file://invalid" }, { ...entry, label: project },
    ...[".git/config", "../sample", "a/../note", "a\\b", "a:stream", "//server/share", "/outside"].map(path => ({ ...entry, path })));
  expect(selections).toEqual([{ id: expect.stringMatching(/^[\da-f]{8}-[\da-f]{4}-8[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/),
    label: entry.label, source: entry.source, fields: ["text"] }]);
  const id = selections[0].id;
  expect(sources.matchesProject(id, project)).toBe(true);
  expect(sources.matchesProject(id, root)).toBe(false);
  expect(select({ ...entry, path: "other.txt" }, { ...entry, label: "Renamed" })[1].id).toBe(id);
  expect(sources.list()[0].id).not.toBe(id);
  projects = [];
  expect(sources.list()).toEqual([]);
  expect(sources.matchesProject(id, project)).toBe(false);
});

// Minimal synthetic Git v2 index. No shell, user config, repo mutation or network.
function index(path: string, mode = 0o100644) {
  const git = join(project, ".git");
  for (const dir of ["objects", "refs"]) mkdirSync(join(git, dir), { recursive: true });
  writeFileSync(join(git, "HEAD"), "ref: refs/heads/fixture\n");
  const header = Buffer.alloc(12);
  header.write("DIRC");
  header.writeUInt32BE(2, 4);
  header.writeUInt32BE(1, 8);
  const entry = Buffer.alloc(Math.ceil((63 + path.length) / 8) * 8);
  entry.writeUInt32BE(mode, 24);
  entry.fill(1, 40, 60);
  entry.writeUInt16BE(path.length, 60);
  entry.write(path, 62);
  const checksum = createHash("sha1").update(header).update(entry).digest();
  writeFileSync(join(git, "index"), Buffer.concat([header, entry, checksum]));
}

// Windows git refuses to run under the fully stripped, PATH-only spawn this
// path uses even with SystemRoot forwarded; see #1790 for the diagnosis.
it.skipIf(process.platform === "win32")("reads only exact stage-zero tracked regular text and rechecks live registration", async () => {
  const path = "sample.txt";
  const text = "fixture work tree";
  writeFileSync(join(project, path), text);
  const [resource] = select({ source: "project", label: "Status", project, path });
  const g = grant(resource);
  index("other.txt");
  await expect(sources.read(g, signal)).rejects.toThrow("unavailable");
  index(path, 0o120000);
  await expect(sources.read(g, signal)).rejects.toThrow("unavailable");
  index(path);
  await expect(sources.read(g, signal)).resolves.toMatchObject({ text, digest: hash(text) });
  const pending = sources.read(g, signal);
  projects = [];
  await expect(pending).rejects.toThrow("unavailable");
});

function note() {
  const entry = { source: "vault", label: "Note", root, path: "note.md" };
  writeFileSync(join(root, entry.path), "fake note");
  return select(entry, ...[".secret/a.md", "secret.txt", "notes/.x.md"].map(path => ({ ...entry, path })));
}

it("refuses hardlinks, binary, oversized and non-UTF8 notes rather than truncating evidence", async () => {
  const choices = note();
  expect(choices).toHaveLength(1);
  const g = grant(choices[0]);
  await expect(sources.read(g, signal)).resolves.toMatchObject({ text: "fake note" });
  const path = join(root, "note.md");
  for (const body of [Buffer.from([0xff]), "hello\0there", "a".repeat(32769)]) {
    writeFileSync(path, body);
    await expect(sources.read(g, signal)).rejects.toThrow("Source unavailable");
  }
  writeFileSync(path, "forbidden");
  linkSync(path, join(root, "alias.md"));
  await expect(sources.read(g, signal)).rejects.toThrow("unavailable");
});

it.skipIf(process.platform === "win32")("refuses a vault directory swapped for a symlink after approval", async () => {
  const vault = join(root, "vault");
  mkdirSync(vault);
  writeFileSync(join(project, "secret.md"), "not approved");
  const g = grant(select({ source: "vault", label: "Note", root: vault, path: "folder/secret.md" })[0]);
  symlinkSync(project, join(vault, "folder"));
  await expect(sources.read(g, signal)).rejects.toThrow(/^Source unavailable$/);
});

it("resolves the stored grant, denies scope substitution, abort, expiration and policy override", async () => {
  const [resource] = note();
  const g = grant(resource, "allow", Date.now() + 10);
  for (const changes of [{ id: randomUUID() }, { revision: 2 }, { agentId: randomUUID() }, { source: "project" as const },
    { fields: [] }, { effect: "prompt" as const }, { verb: "write" as const }, { recipientId: "other" }]) {
    await expect(sources.read({ ...g, ...changes }, signal)).rejects.toThrow("unavailable");
  }
  await expect(sources.read(g, AbortSignal.abort())).rejects.toThrow("unavailable");
  vi.setSystemTime(Date.now() + 10);
  await expect(sources.read(g, signal)).rejects.toThrow("unavailable");
  const allowed = grant(resource);
  const denial = grant(resource, "deny");
  await expect(sources.read(allowed, signal)).rejects.toThrow("unavailable");
  submit({ kind: "revoke", grantId: denial.id }, 1);
  await expect(sources.read(allowed, signal)).resolves.toMatchObject({ text: "fake note" });
  submit({ kind: "revoke", grantId: allowed.id }, 1);
  await expect(sources.read(allowed, signal)).rejects.toThrow("unavailable");
});

it("admits a prompt only with its one live approved claim, never a replay", async () => {
  const g = grant(note()[0], "prompt");
  const db = store.db;
  const id = randomUUID(), parent = randomUUID(), decision = randomUUID(), item = randomUUID(), claim = randomUUID();
  const owner = db.prepare("SELECT homeId,epoch FROM agents WHERE id=?").get(agentId)!;
  const parameters = { executionId: parent, continuationId: id, itemRevision: 1, effect: { resourceId: g.resourceId,
    resourceRevision: 1, intent: { kind: "lookup", grantId: g.id }, evidence: [g.id] } };
  db.prepare(`INSERT INTO items(id,agentId,actor,kind,summary,quote,state,urgent,updatedAt)
    VALUES(?,?,?,'assignment','fixture','quoted','active',0,0)`).run(item, agentId, canonical(actor));
  db.prepare(`INSERT INTO executions(id,agentId,threadId,epoch,itemId,rootId,parentId,kind,dueAt,actor,input,status,leaseUntil)
    VALUES(?,?,?,?,?,?,?,'check',0,?,'fixture','running',?)`)
    .run(id, agentId, owner.homeId, owner.epoch, item, parent, parent, canonical(actor), Date.now() + 5000);
  db.prepare(`INSERT INTO decisions(id,agentId,itemId,epoch,digest,effect,evidence,expiresAt,actor,parameters,audience,resourceRevision,verdict)
    VALUES(?,?,?,?,'digest','lookup',?,?,?,?,'operator',1,'approve')`)
    .run(decision, agentId, item, owner.epoch, canonical([g.id]), Date.now() + 1000, canonical(actor), canonical(parameters));
  db.prepare("INSERT INTO effects(id,executionId,digest,status,decisionId) VALUES(?,?,'digest','claimed',?)").run(claim, id, decision);
  await expect(sources.read(g, signal)).rejects.toThrow("unavailable");
  await expect(sources.read(g, signal, randomUUID())).rejects.toThrow("unavailable");
  const now = Date.now();
  vi.setSystemTime(now + 1000);
  await expect(sources.read(g, signal, claim)).rejects.toThrow("unavailable");
  vi.setSystemTime(now);
  await expect(sources.read(g, signal, claim)).resolves.toMatchObject({ text: "fake note" });
  await expect(sources.read(g, signal, claim)).rejects.toThrow("unavailable");
});

it("requires a current event binding and authenticated, digest-consistent evidence; rotation invalidates the grant", async () => {
  const binding = { kind: "event", id: randomUUID(), agentId, revision: 0, enabled: true, accountId: "fixture", recipientId: "test" } as const;
  const id = submit({ kind: "manageBinding", action: "connect", binding }, 0);
  const entry = { label: "Events", source: "event", bindingId: id, accountId: "fixture", recipientId: "test", revision: 1 };
  const [resource] = select(entry);
  const connected = { ...binding, id, revision: 1 };
  expect(resource.id).toBe(eventResourceId(connected));
  const g = grant(resource);
  await expect(sources.read(g, signal)).rejects.toThrow("unavailable");
  const at = Date.now();
  store.db.prepare("INSERT INTO source_events VALUES(?,?,?,?)").run(resource.id, "fixture", hash("fixture"), at);
  await expect(sources.read(g, signal)).resolves.toEqual({ text: "fixture", digest: hash("fixture"), at });
  store.db.exec("UPDATE source_events SET text='changed'");
  await expect(sources.read(g, signal)).rejects.toThrow("unavailable");
  submit({ kind: "manageBinding", action: "rotate", binding: connected }, 1);
  expect(sources.list()).toEqual([]);
  expect(select({ ...entry, revision: 2 })[0].id).not.toBe(resource.id);
  await expect(sources.read(g, signal)).rejects.toThrow("unavailable");
});

function seedBank(file: string) {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    db.exec(`CREATE TABLE working_memory(id TEXT PRIMARY KEY, content TEXT NOT NULL, source TEXT, timestamp TEXT,
      session_id TEXT, importance REAL, metadata_json TEXT, veracity TEXT, memory_type TEXT, consolidated_at TEXT,
      scope TEXT, trust_tier TEXT, superseded_by TEXT, created_at TEXT)`);
    const insert = db.prepare("INSERT INTO working_memory(id,content,metadata_json,scope,created_at) VALUES(?,?,?,'global',?)");
    for (const [id, cwd] of [["global", undefined], ["local", project], ["other", root]]) {
      insert.run(id!, `${id} fixture`, JSON.stringify({ cwd }), new Date().toISOString());
    }
  } finally { db.close(); }
}

it("confines reads to approved rows, bank, cwd and verified read-only schema", async () => {
  const baseDir = join(root, "memory");
  const bank = "work-abc";
  const globalFile = join(baseDir, "mnemopi.db"), projectFile = join(baseDir, "banks", bank, "mnemopi.db");
  seedBank(globalFile);
  seedBank(projectFile);
  const before = readFileSync(projectFile);
  const local = { source: "projectMemory", project, label: "Local", baseDir, bank, approved: true, ids: ["local"] };
  const global = { source: "globalMemory", label: "Global", baseDir, bank: "default", approved: true, ids: ["global"] };
  const [a, b, wrongProject, wrongScope] = select(local, global, { ...local, ids: ["other"] }, { ...global, ids: ["local"] });
  const approved = grant(a);
  await expect(sources.read(approved, signal)).resolves.toMatchObject({ text: "local fixture", at: Date.now() });
  await expect(sources.read(grant(b), signal)).resolves.toMatchObject({ text: "global fixture" });
  for (const r of [wrongProject, wrongScope]) await expect(sources.read(grant(r), signal)).rejects.toThrow("unavailable");
  expect(readFileSync(projectFile).equals(before)).toBe(true);
  const db = new DatabaseSync(projectFile);
  db.exec("ALTER TABLE working_memory ADD COLUMN unknown TEXT");
  db.close();
  await expect(sources.read(approved, signal)).rejects.toThrow("unavailable");
  expect(select({ ...local, approved: false }, { ...global, ids: [] }, { ...global, backend: "external" })).toEqual([]);
});

it("pins the exact MCP account, operation and schema and fences response size, redirects, revocation and mixed tools", async () => {
  const tool = { name: "get_status", annotations: { readOnlyHint: true, destructiveHint: false },
    inputSchema: { type: "object", properties: { id: { type: "string" } }, additionalProperties: false, required: ["id"] } };
  const calls: unknown[] = [];
  let advertised: unknown = tool;
  let text = "service fixture";
  let redirect = false;
  let onList: (() => void) | undefined;
  const server = createServer(async (req, res) => {
    let json = "";
    for await (const chunk of req) json += chunk;
    const { method, id, params } = JSON.parse(json);
    if (req.url !== "/rpc" || req.headers.authorization !== "Bearer synthetic-token" || req.headers["x-account-id"] !== "fixture") {
      res.writeHead(403).end(); return;
    }
    if (redirect) { res.writeHead(307, { Location: "/blocked" }).end(); return; }
    if (method === "notifications/initialized") { res.writeHead(202).end(); return; }
    if (method === "tools/list") onList?.();
    if (method === "tools/call") calls.push(params);
    const result = method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: { tools: {} } }
      : method === "tools/list" ? { tools: [{ name: "new_tool" }, advertised] } : { content: [{ type: "text", text }] };
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("fixture missing");
    const entry = { source: "mcp", label: "Sample", operation: tool.name, schemaDigest: hash(canonical(tool)), reviewedReadOnly: true,
      endpoint: `http://127.0.0.1:${address.port}/rpc`, accountId: "fixture", tokenEnv: "OMP_UI_AGENT_MCP_TEST", arguments: { id: "one" } };
    env[entry.tokenEnv] = "synthetic-token";
    const [r] = select(entry);
    const g = grant(r);
    await expect(sources.read(g, signal)).resolves.toMatchObject({ text });
    expect(calls).toEqual([{ name: "get_status", arguments: { id: "one" } }]);
    advertised = { ...tool, description: "changed contract" };
    await expect(sources.read(g, signal)).rejects.toThrow("unavailable");
    advertised = { ...tool, inputSchema: { ...tool.inputSchema, properties: { ...tool.inputSchema.properties, write: { type: "boolean" } } } };
    const [mixed] = select({ ...entry, schemaDigest: hash(canonical(advertised)) });
    await expect(sources.read(grant(mixed), signal)).rejects.toThrow("unavailable");
    expect(calls).toHaveLength(1);
    advertised = tool;
    select(entry);
    redirect = true;
    await expect(sources.read(g, signal)).rejects.toThrow("unavailable");
    redirect = false;
    text = "a".repeat(140000);
    await expect(sources.read(g, signal)).rejects.toThrow("unavailable");
    onList = () => submit({ kind: "revoke", grantId: g.id }, 1);
    await expect(sources.read(g, signal)).rejects.toThrow("unavailable");
    expect(calls).toHaveLength(2);
    env[entry.tokenEnv] = "rotated-token";
    expect(sources.list()[0].id).not.toBe(r.id);
    expect(select({ ...entry, reviewedReadOnly: false }, { ...entry, endpoint: "http://invalid.test" })).toEqual([]);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

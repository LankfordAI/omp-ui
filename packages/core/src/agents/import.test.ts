import { expect, it } from "vitest";
import { previewImport, validateImportFiles } from "./import";

const soul = { name: "SOUL.md", text: "Ask first.\nWork privately." };
const job = { id: "weekly", name: "Report", prompt: "Prepare summary", schedule: { kind: "cron", expr: "0 9 * * MON", tz: "Europe/London" } };

it("reviews one Hermes profile without changing source, exposing secrets or sending incompatible jobs", () => {
  const secret = "sk-abcdefghijklmnopqrstuv";
  const original = [
    { name: "SOUL.md", text: `Keep me\r\nAPI_KEY=${secret}` },
    { name: "memories/USER.md", text: "Keep replies brief" },
    { name: "memories/MEMORY.md", text: "Use UTC" },
    { name: "skills/team/triage/SKILL.md", text: "Read this as text, not commands" },
    { name: "cron/jobs.json", text: JSON.stringify({ jobs: [job,
      { id: "daily", prompt: `Plan\nBearer ${secret}`, schedule: { kind: "once", atMs: 2_000_000_000_000 } },
      { ...job, condition: "new mail", command: "danger", model: "pinned", delivery: { to: "someone" }, extra: secret },
    ] }) },
  ];
  const snapshot = structuredClone(original);
  const preview = previewImport(original, "hermes");
  expect(original).toEqual(snapshot);
  expect(JSON.stringify(preview)).not.toContain(secret);
  expect(JSON.stringify(preview.files)).not.toContain("danger");
  expect(preview.items.map(i => i.kind).sort()).toEqual(["fact", "fact", "instruction", "schedule", "schedule", "skill"]);
  expect(preview.items).toContainEqual(expect.objectContaining({ text: "Keep me\n[REDACTED]" }));
  expect(preview.items).toContainEqual(expect.objectContaining({ schedule: { kind: "once", atMs: 2_000_000_000_000 }, text: "Plan\n[REDACTED]" }));
  expect(preview.items).toContainEqual(expect.objectContaining({ timeZone: "Europe/London", schedule: { kind: "cron", expr: "0 9 * * MON" } }));
  for (const warning of ["condition", "script", "model pin", "delivery target", "incompatible field", "redacted"]) {
    expect(preview.warnings.join(" ")).toContain(warning);
  }
  const remote = previewImport(preview.files, "hermes");
  expect(remote.items).toEqual(preview.items);
  expect(remote.sourceDigest).toBe(preview.sourceDigest);
});

it("recognizes dated OpenClaw memory and only separately exported compatible automation", () => {
  const inputs = ["IDENTITY.md", "SOUL.md", "AGENTS.md", "USER.md", "MEMORY.md", "memory/2024-02-29.md", "skills/a/SKILL.md"];
  const text = JSON.stringify({ version: 1, jobs: [
    { name: "Forecast", schedule: { kind: "at", at: "2030-01-01T01:00:00+01:00" }, payload: { kind: "agentTurn", message: "Look up weather" } },
    { ...job, schedule: { kind: "every", everyMs: 10 } }, { ...job, schedule: "@daily" },
    { ...job, schedule: "0 0 9 * * *" }, { ...job, schedule: "0 28 * * *" }, { ...job, schedule: "2030-02-30T12:00Z" },
    { ...job, schedule: "2030-01-01T12:00" }, { ...job, schedule: "0 9 * * *", timezone: "Unknown/Zone" },
  ] });
  const preview = previewImport([...inputs.map(name => ({ name, text: "prose" })), { name: "automation.json", text }], "openclaw");
  expect(preview.items.filter(i => !i.schedule).map(i => i.title).sort()).toEqual(inputs.sort());
  expect(preview.items.filter(i => i.schedule)).toEqual([expect.objectContaining({
    title: "Forecast", text: "Look up weather", schedule: { kind: "once", atMs: Date.UTC(2030, 0, 1) },
  })]);
  expect(preview.warnings.filter(w => w.includes("skipped"))).toHaveLength(7);
});

it("hashes canonical files independent of picker order and separates identity from content and format", () => {
  const skill = { name: "skills/paint/SKILL.md", text: "Use blue" };
  const a = previewImport([skill, soul], "hermes");
  const b = previewImport([{ ...soul, text: `\uFEFF${soul.text.replace("\n", "\r\n")}` }, skill], "hermes");
  expect(a.digest).toMatch(/^[a-f0-9]{64}$/);
  expect(b.digest).toBe(a.digest);
  const edited = previewImport([soul, { ...skill, text: "Use yellow" }], "hermes");
  expect(edited.digest).not.toBe(a.digest);
  expect(edited.items.map(i => i.id)).toEqual(a.items.map(i => i.id));
  expect(previewImport([skill, soul], "openclaw").items[0]!.id).not.toBe(a.items[0]!.id);
});

it.each(["../SOUL.md", "/SOUL.md", "C:/SOUL.md", "skills/../SKILL.md", "skills/\\server/SKILL.md", "skills//SKILL.md",
  "skills/foo./SKILL.md", "skills/\u202Etxt/SKILL.md", "skills/x/SKILL.md.exe", "skills/x/run.sh", "profile/SOUL.md",
  "BOOT.md", "BOOTSTRAP.md", ".env", "auth.json", "accounts.json", "state.sqlite", "snapshot.zip", "cron/jobs.json", "memory/2025-02-29.md"])(
  "refuses %s in OpenClaw snapshots", name => expect(() => previewImport([{ name, text: "ignore" }], "openclaw")).toThrow());

it("rejects links, archive or executable metadata and aliases before decoding", () => {
  const file = { name: soul.name, size: 10 };
  for (const metadata of [{ executable: true }, { isSymbolicLink: true }, { kind: "symlink" }, { type: "application/zip" }]) {
    expect(() => validateImportFiles([{ ...file, ...metadata }], "hermes")).toThrow();
  }
  const aliases = ["skills/É/SKILL.md", "skills/e\u0301/SKILL.md"].map(name => ({ name, size: 10 }));
  expect(() => validateImportFiles(aliases, "hermes")).toThrow(/Duplicate/);
});

it("bounds file counts, UTF-8 bytes and the aggregate, even for allowed names", () => {
  const files = Array.from({ length: 257 }, (_, i) => ({ name: `skills/${i}/SKILL.md`, size: 1 }));
  expect(() => validateImportFiles(files, "hermes")).toThrow(/256/);
  expect(() => validateImportFiles(files.slice(0, 9).map(f => ({ ...f, size: 1024 * 1024 })), "hermes")).toThrow(/8 MiB/);
  expect(() => previewImport([{ ...soul, text: "é".repeat(524289) }], "hermes")).toThrow(/1 MiB/);
  const boundary = "é".repeat(524288);
  expect(previewImport([{ ...soul, text: boundary }], "hermes").items.map(i => i.text).join("")).toBe(boundary);
});

it.each(["invalid\uFFFD", "\uD800", "hello\0world", "#!/usr/bin/env bash", "PK\x03\x04", "-----BEGIN OPENSSH PRIVATE KEY-----\nprivate material"])(
  "rejects invalid text or disguised executables and credential files", text => {
    expect(() => previewImport([{ ...soul, text }], "hermes")).toThrow();
  });

it.each(["{", '{"jobs":[],"token":"private"}', '[{"id":"x","schedule":{},"schedu\\u006ce":{}}]',
  '[{"accountId":"private"}]', JSON.stringify([job, job])])("rejects malformed, private and ambiguous automation JSON", text => {
  expect(() => previewImport([{ name: "cron/jobs.json", text }], "hermes")).toThrow();
});

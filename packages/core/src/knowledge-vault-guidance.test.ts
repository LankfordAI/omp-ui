import { describe, expect, it } from "vitest";
import { VAULT_GUIDE_URI } from "./guides";
import {
  KNOWLEDGE_VAULT_TEXT_MAX,
  knowledgeVaultGuidance,
  knowledgeVaultGuide,
} from "./knowledge-vault-guidance";

describe("knowledgeVaultGuidance (#766, #1655, #1656)", () => {
  it("is null when nothing touches a vault and there is no day part", () => {
    expect(knowledgeVaultGuidance({ write: null, dayWriteUp: false, voice: "user" })).toBeNull();
  });

  it("is compact, preserves the proactive trigger, and points to omp-ui://guide/vault", () => {
    const write = knowledgeVaultGuidance({
      write: { vault: "Notes", both: false },
      dayWriteUp: true,
      voice: "user",
    })!;
    expect(write.length).toBeLessThan(450);
    expect(write).toContain('Obsidian vault "Notes"');
    expect(write).toContain("when a decision settles");
    expect(write).toContain("Day write-up");
    expect(write).toContain(VAULT_GUIDE_URI);

    const both = knowledgeVaultGuidance({
      write: { vault: "Notes", both: true },
      dayWriteUp: true,
      voice: "user",
    })!;
    expect(both).toContain("repo docs/");
    expect(both).toContain(VAULT_GUIDE_URI);

    const dayOnly = knowledgeVaultGuidance({ write: null, dayWriteUp: true, voice: "user" })!;
    expect(dayOnly.length).toBeLessThan(300);
    expect(dayOnly).toContain("Day write-ups");
    expect(dayOnly).toContain(VAULT_GUIDE_URI);
  });
});

describe("knowledgeVaultGuide (#1656)", () => {
  it("is null when nothing touches a vault and there is no day part", () => {
    expect(knowledgeVaultGuide({ write: null, dayWriteUp: false, voice: "user" })).toBeNull();
  });

  it("fits KNOWLEDGE_VAULT_TEXT_MAX at its longest", () => {
    const guide = knowledgeVaultGuide({
      write: { vault: "V".repeat(255), both: true },
      dayWriteUp: true,
      voice: "user",
    })!;
    expect(guide.length).toBeLessThanOrEqual(KNOWLEDGE_VAULT_TEXT_MAX);
  });

  it("speaks on the user's behalf by default and as the assistant when chosen", () => {
    const user = knowledgeVaultGuide({ write: { vault: "Notes", both: false }, dayWriteUp: false, voice: "user" })!;
    expect(user).toContain("the user's own voice");
    expect(user).not.toContain("your own voice as the user's assistant");
    const assistant = knowledgeVaultGuide({ write: null, dayWriteUp: true, voice: "assistant" })!;
    expect(assistant).toContain("your own voice as the user's assistant");
    expect(assistant).not.toContain("the user's own voice");
  });

  it("includes both-home suffix, day write-up, and reply-link guidance as configured", () => {
    const both = knowledgeVaultGuide({ write: { vault: "Notes", both: true }, dayWriteUp: true, voice: "user" })!;
    expect(both).toContain('Obsidian vault "Notes"');
    expect(both).toContain("repo docs/");
    expect(both).toContain("omp-ui://sessions");
    expect(both).toContain("Reply link Markdown");

    const dayOnly = knowledgeVaultGuide({ write: null, dayWriteUp: true, voice: "user" })!;
    expect(dayOnly).not.toContain("Obsidian vault");
    expect(dayOnly).toContain("omp-ui://sessions");
    expect(dayOnly).toContain("Reply link Markdown");
  });
});

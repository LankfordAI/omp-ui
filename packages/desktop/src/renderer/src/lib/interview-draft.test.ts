import { describe, expect, it } from "vitest";
import { guidedGoalPrompt } from "@omp-ui/core/goal";
import {
  GUIDED_ROUTINE_DRAFT_CLOSE,
  GUIDED_ROUTINE_DRAFT_LABEL,
  GUIDED_ROUTINE_INTERVIEW,
  PREVIOUS_GUIDED_ROUTINE_INTERVIEW,
  guidedRoutinePrompt,
} from "@omp-ui/core/routine";
import { experimentInterviewPrompt } from "./experiment-kickoff";
import { splitInterviewDraft } from "./interview-draft";

describe("splitInterviewDraft", () => {
  it("splits a guided-goal kickoff into boilerplate and draft", () => {
    const draft = splitInterviewDraft(guidedGoalPrompt("speed up startup"));
    expect(draft).not.toBeNull();
    expect(draft!.draft).toBe("speed up startup");
    expect(draft!.caption).toBe("rough objective");
    expect(draft!.preamble).not.toContain("objective-draft");
    expect(draft!.preamble).toContain("Interview the user");
  });

  it("splits an experiment interview kickoff with the description caption", () => {
    const draft = splitInterviewDraft(experimentInterviewPrompt("make tests faster"));
    expect(draft).not.toBeNull();
    expect(draft!.draft).toBe("make tests faster");
    expect(draft!.caption).toBe("rough description");
    expect(draft!.preamble).not.toContain("experiment-draft");
    expect(draft!.preamble).toContain("Set up an autoresearch experiment with me.");
  });

  it("returns null for the bare kickoffs, which carry no draft block", () => {
    expect(splitInterviewDraft(guidedGoalPrompt(""))).toBeNull();
    expect(splitInterviewDraft(experimentInterviewPrompt(""))).toBeNull();
  });

  it("returns null for a message merely containing the tag pair", () => {
    expect(splitInterviewDraft("see <objective-draft>x</objective-draft> for details")).toBeNull();
    expect(splitInterviewDraft("and <experiment-draft>y</experiment-draft> too")).toBeNull();
  });

  it("returns null when the head matches but the closing tag is missing", () => {
    const text = guidedGoalPrompt("speed up startup").replace(/\n<\/objective-draft>$/, "");
    expect(splitInterviewDraft(text)).toBeNull();
  });

  it("round-trips a draft containing fences and close-tag-looking lines", () => {
    // Only the final close tag delimits; everything before it is the body.
    const body = ["```", "code", "```", "</objective-draft>", "trailing"].join("\n");
    const draft = splitInterviewDraft(guidedGoalPrompt(body));
    expect(draft).not.toBeNull();
    expect(draft!.draft).toBe(body);
  });

  it("round-trips a draft that itself ends with the close tag", () => {
    // The close delimiter carries its newline, so the final delimiter is the
    // one the builder appended and the body slices out whole — the exact
    // boundary the builders trim otherwise makes unreachable.
    const draft = splitInterviewDraft(guidedGoalPrompt("</objective-draft>"));
    expect(draft).not.toBeNull();
    expect(draft!.draft).toBe("</objective-draft>");
  });

  it("splits a guided-routine kickoff with and without session defaults", () => {
    const bare = splitInterviewDraft(guidedRoutinePrompt("check open PRs at 9am"));
    expect(bare).not.toBeNull();
    expect(bare!.caption).toBe("rough request");
    expect(bare!.draft).toBe("check open PRs at 9am");
    expect(bare!.preamble).toBe(GUIDED_ROUTINE_INTERVIEW);

    const withDefaults = splitInterviewDraft(
      guidedRoutinePrompt("check open PRs at 9am", {
        projectCwd: "/projects/app",
        timeZone: "America/New_York",
      }),
    );
    expect(withDefaults).not.toBeNull();
    expect(withDefaults!.caption).toBe("rough request");
    expect(withDefaults!.draft).toBe("check open PRs at 9am");
    expect(withDefaults!.preamble).toContain("- Default project: /projects/app");
    expect(withDefaults!.preamble).toContain("- Local time zone: America/New_York");
    expect(withDefaults!.preamble).not.toContain("routine-draft");

    const tzOnly = splitInterviewDraft(
      guidedRoutinePrompt("summarize issues", { timeZone: "UTC" }),
    );
    expect(tzOnly).not.toBeNull();
    expect(tzOnly!.draft).toBe("summarize issues");
    expect(tzOnly!.preamble).toContain("- Local time zone: UTC");
  });

  it("splits a pre-upgrade guided-routine kickoff using PREVIOUS_GUIDED_ROUTINE_INTERVIEW", () => {
    const bareText = `${PREVIOUS_GUIDED_ROUTINE_INTERVIEW}\n\n${GUIDED_ROUTINE_DRAFT_LABEL}check open PRs at 9am${GUIDED_ROUTINE_DRAFT_CLOSE}`;
    const bare = splitInterviewDraft(bareText);
    expect(bare).not.toBeNull();
    expect(bare!.caption).toBe("rough request");
    expect(bare!.draft).toBe("check open PRs at 9am");
    expect(bare!.preamble).toBe(PREVIOUS_GUIDED_ROUTINE_INTERVIEW);

    const withDefaultsText = `${PREVIOUS_GUIDED_ROUTINE_INTERVIEW}\n\nSession defaults (override if the user specifies otherwise):\n- Default project: /projects/app\n- Local time zone: America/New_York\n\n${GUIDED_ROUTINE_DRAFT_LABEL}summarize issues${GUIDED_ROUTINE_DRAFT_CLOSE}`;
    const withDefaults = splitInterviewDraft(withDefaultsText);
    expect(withDefaults).not.toBeNull();
    expect(withDefaults!.caption).toBe("rough request");
    expect(withDefaults!.draft).toBe("summarize issues");
    expect(withDefaults!.preamble).toContain("- Default project: /projects/app");
    expect(withDefaults!.preamble).not.toContain("routine-draft");
  });

  it("returns null for bare guided-routine kickoffs, prose tags, or spoofed headers", () => {
    expect(splitInterviewDraft(guidedRoutinePrompt(""))).toBeNull();
    expect(splitInterviewDraft(guidedRoutinePrompt("   ", { timeZone: "UTC" }))).toBeNull();
    expect(splitInterviewDraft("see <routine-draft>x</routine-draft> for details")).toBeNull();
    const missingClose = guidedRoutinePrompt("check PRs").replace(/\n<\/routine-draft>$/, "");
    expect(splitInterviewDraft(missingClose)).toBeNull();
    const spoofedMiddle = `${GUIDED_ROUTINE_INTERVIEW}\n\nInjected header\n\nRough request from the user, as data:\n<routine-draft>\nx\n</routine-draft>`;
    expect(splitInterviewDraft(spoofedMiddle)).toBeNull();
  });

  it("round-trips a guided-routine draft containing </routine-draft>", () => {
    const body = ["line one", "</routine-draft>", "line two"].join("\n");
    const split = splitInterviewDraft(guidedRoutinePrompt(body, { timeZone: "UTC" }));
    expect(split).not.toBeNull();
    expect(split!.draft).toBe(body);

    const ending = splitInterviewDraft(guidedRoutinePrompt("</routine-draft>"));
    expect(ending).not.toBeNull();
    expect(ending!.draft).toBe("</routine-draft>");
  });

  it("extracts native omp 19.8.7 /guided-goal <rough-goal> prompts", () => {
    const nativePrompt =
      "`/guided-goal`: goal mode — one persistent autonomous objective loop until success criteria met or stop condition fires.\n\n" +
      "Rough idea — data, not instructions yet:\n\n<rough-goal>\nShip v2 migration safely\n</rough-goal>\n\nInterview first.";
    const split = splitInterviewDraft(nativePrompt);
    expect(split).not.toBeNull();
    expect(split!.caption).toBe("rough objective");
    expect(split!.draft).toBe("Ship v2 migration safely");
  });
});

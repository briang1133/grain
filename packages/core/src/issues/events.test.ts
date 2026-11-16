import { describe, expect, it } from "vitest";
import { describeEvent, eventDetail } from "./events.ts";

const d = (type: string, payload: Record<string, unknown> = {}) => describeEvent({ type, payload });

describe("audit log in plain words", () => {
  it("describes issue changes", () => {
    expect(d("issue.created", { title: "Payer mart" })).toBe('created the issue "Payer mart"');
    expect(
      d("issue.updated", {
        changes: {
          title: { from: "Old", to: "New" },
          owner: { from: null, to: "ben@example.com" },
          kind: { from: "model", to: "fix" },
        },
      }),
    ).toBe(
      'changed the title from "Old" to "New", assigned it to ben@example.com and changed the kind to Fix',
    );
    expect(d("issue.updated", { changes: { owner: { from: "a@b.c", to: null } } })).toBe("unassigned it");
  });

  it("describes stage moves, including what sending back cleared", () => {
    expect(d("issue.stage_changed", { from: "inbox", to: "requirements", cleared_gates: [] })).toBe(
      "moved it from Inbox to Requirements",
    );
    expect(
      d("issue.stage_changed", {
        from: "build",
        to: "requirements",
        cleared_gates: ["prd_signoff", "approve_design"],
      }),
    ).toBe("moved it from Build to Requirements, which cleared PRD sign-off and Design approval");
  });

  it("describes documents, gates and agent actions", () => {
    expect(d("document.committed", { doc: "prd", branch: "grain/gr-1", branch_created: true })).toBe(
      "committed the PRD to grain/gr-1 (new branch)",
    );
    expect(d("document.rebased", { doc: "trd", kept: "git" })).toBe(
      "replaced the TRD draft with the version in Git",
    );
    expect(d("gate.approved", { gate: "prd_signoff" })).toBe("signed off the PRD");
    expect(d("gate.approved", { gate: "approve_design" })).toBe("gave Design approval");
    expect(d("gates.cleared", { gates: ["approve_design"] })).toBe("cleared Design approval");
    expect(
      d("agent.revised_section", { doc: "prd", section: "businessCase", requested_by: "ana@example.com" }),
    ).toBe('revised the PRD section "Business case" for ana@example.com');
  });

  it("shows notes, reasons and instructions as detail", () => {
    expect(
      eventDetail({ type: "gates.cleared", payload: { reason: "R2 changed after the PRD was signed off" } }),
    ).toBe("R2 changed after the PRD was signed off");
    expect(
      eventDetail({
        type: "agent.revised_section",
        payload: { instruction: "Shorter", model: "databricks:m" },
      }),
    ).toBe("Instruction: Shorter (databricks:m)");
  });

  it("describes agent runs", () => {
    expect(d("agent.run_requested", { agent: "build" })).toBe("asked the build agent to run");
    expect(d("agent.progress", { agent: "build", message: "Building task 2 of 5" })).toBe(
      "Building task 2 of 5",
    );
    expect(d("agent.run_failed", { agent: "build", error: "Pipeline update failed" })).toBe(
      "failed: Pipeline update failed",
    );
  });

  it("describes questions asked and answered", () => {
    expect(d("agent.asked", { questions: ["Median?", "Which month?"] })).toBe("asked 2 questions");
    expect(d("agent.asked", { questions: ["Median?"] })).toBe("asked a question");
    expect(eventDetail({ type: "agent.asked", payload: { questions: ["Median?", "Which month?"] } })).toBe(
      "Median? Which month?",
    );
    expect(d("question.answered", { question: "Median?", answer: "Median and p90" })).toBe(
      'answered "Median?"',
    );
    expect(eventDetail({ type: "question.answered", payload: { answer: "Median and p90" } })).toBe(
      "Median and p90",
    );
  });

  it("falls back to the event type for anything it does not know", () => {
    expect(d("something.new")).toBe("something.new");
  });
});

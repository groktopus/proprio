import { describe, expect, it } from "vitest";
import { taskCohortExportRequestSchema } from "./task-cohort-export.js";

describe("task cohort export request", () => {
  it("compares timestamp instants instead of ISO string punctuation", () => {
    expect(taskCohortExportRequestSchema.safeParse({
      from: "2026-01-01T00:00:00Z",
      to: "2026-01-01T00:00:00.001Z",
    }).success).toBe(true);
  });
});

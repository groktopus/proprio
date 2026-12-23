import { z } from "zod";
import type { CompactIssue } from "./types/issue.js";

export const ISSUE_LIST_NEXT_AFTER_UPDATED_HEADER = "X-Proprio-Next-After-Updated";

const timestamp = z.string().datetime({ precision: 6 });
const cursorTuple = z.tuple([timestamp, timestamp, z.string().uuid()]);

export const issueAfterUpdatedSchema = z.union([
  z.literal("start"),
  z.string().length(92).transform((value, ctx) => {
    const cursor = cursorTuple.safeParse(value.split(","));
    if (!cursor.success) {
      ctx.addIssue({ code: "custom", message: "Invalid updated task cursor" });
      return z.NEVER;
    }
    const [lastActivityAt, updatedAt, id] = cursor.data;
    return { lastActivityAt, updatedAt, id };
  }),
]);

export interface CompactIssueUpdatedPage {
  items: CompactIssue[];
  nextAfterUpdated: string | null;
}

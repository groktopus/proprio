import { createHash } from "node:crypto";

export function ordered(items, seed, key) {
  return [...items].sort((a, b) => {
    const order = value => createHash("sha256").update(JSON.stringify([seed, key(value)])).digest("hex");
    return order(a).localeCompare(order(b));
  });
}

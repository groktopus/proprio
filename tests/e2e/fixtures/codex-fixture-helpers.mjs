export const cliProbeResponse = () => JSON.stringify({
  type: "item.completed", item: { type: "agent_message", text: "hello" },
});

export const codexFixtureApiKey = "synthetic-codex-fixture-key";

export function assertCodexFixtureAccount() {
  if (process.env.OPENAI_API_KEY !== codexFixtureApiKey) {
    throw new Error("The Codex fixture did not receive its saved synthetic account");
  }
}

export function installCodexFixtureAccountProbe() {
  if (process.env.NODE_ENV !== "test") throw new Error("Codex fixture account probe requires NODE_ENV=test");
  const request = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname !== "api.openai.com") return request(input, init);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (url.href !== "https://api.openai.com/v1/models" || method !== "GET") {
      return Promise.reject(new Error("Unexpected OpenAI request in the Codex fixture"));
    }
    return Promise.resolve(new Response(null, {
      status: headers.get("authorization") === `Bearer ${codexFixtureApiKey}` ? 200 : 401,
    }));
  };
}

export function resultText(result) {
  if (result?.isError) throw new Error(JSON.stringify(result));
  const content = result?.data?.content ?? result?.contentItems ?? result?.content ?? [];
  if (!Array.isArray(content)) throw new Error("Tool returned no text content");
  return content.filter((item) => item?.type === "text").map((item) => item.text).join("\n");
}

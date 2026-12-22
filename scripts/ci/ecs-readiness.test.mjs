import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const task = JSON.parse(readFileSync(new URL("../../docker/ecs-task-definition.json", import.meta.url), "utf8"));
const { command, timeout } = task.containerDefinitions.find(({ name }) => name === "proprio-server").healthCheck;

test("the ECS health command requires an HTTP success with status ok", async (t) => {
  let response;
  let requests = [];
  const server = createServer(async (req, res) => {
    requests.push(req.url);
    if (req.url === "/ready") {
      res.end('{"status":"ok"}');
      return;
    }
    const { statusCode, headers, body, delayMs } = response;
    if (delayMs) await delay(delayMs);
    res.writeHead(statusCode, { "Content-Type": "application/json", ...headers });
    res.end(body);
  });
  t.after(() => server.close());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = String(server.address().port);

  const cases = [
    { name: "recovering", statusCode: 200, body: '{"status":"starting"}', healthy: false },
    { name: "ready", statusCode: 200, body: '{"status":"ok"}', healthy: true },
    { name: "ready after four seconds", statusCode: 200, body: '{"status":"ok"}', delayMs: 4250, healthy: true },
    { name: "ready with a padded numeric port", statusCode: 200, body: '{"status":"ok"}', port: ` ${port} `, healthy: true },
    {
      name: "ready with an inherited HTTP proxy",
      statusCode: 200,
      body: '{"status":"ok"}',
      env: { NODE_USE_ENV_PROXY: "1", HTTP_PROXY: `http://127.0.0.1:${port}`, http_proxy: `http://127.0.0.1:${port}`, NO_PROXY: "", no_proxy: "" },
      healthy: true,
    },
    { name: "ready warm standby", statusCode: 200, body: '{"status":"ok","warmStandby":true}', healthy: true },
    { name: "recovering warm standby", statusCode: 200, body: '{"status":"starting","warmStandby":true}', healthy: false },
    { name: "malformed JSON", statusCode: 200, body: '{"status":"ok"', healthy: false },
    { name: "missing status", statusCode: 200, body: "{}", healthy: false },
    { name: "database unavailable", statusCode: 503, body: '{"status":"unhealthy","error":"database_unreachable"}', healthy: false },
    { name: "HTTP failure with a ready body", statusCode: 503, body: '{"status":"ok"}', healthy: false },
    { name: "redirect to ready", statusCode: 302, body: '{"status":"ok"}', headers: { Location: "/ready" }, healthy: false },
  ];
  for (const scenario of cases) {
    await t.test(scenario.name, async () => {
      response = scenario;
      requests = [];
      const [mode, executable, ...args] = command;
      assert.ok(mode === "CMD" || mode === "CMD-SHELL");
      const child = spawn(executable, args, {
        env: { ...process.env, PORT: scenario.port ?? port, ...scenario.env },
        shell: mode === "CMD-SHELL",
        stdio: "ignore",
        // The delayed fixture tests the probe's own behavior; ECS owns the outer deadline.
        timeout: scenario.delayMs ? 15000 : timeout * 1000,
      });
      const [exitCode, signal] = await once(child, "exit");
      assert.equal(signal, null);
      assert.deepEqual(requests, ["/api/health"]);
      assert.equal(exitCode === 0, scenario.healthy);
    });
  }
});

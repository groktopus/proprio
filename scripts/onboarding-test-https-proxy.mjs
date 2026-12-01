import { createServer } from "node:https";
import { readFileSync } from "node:fs";
import { request } from "node:http";

const keyPath = process.env.SMOKE_HTTPS_PROXY_KEY;
const certPath = process.env.SMOKE_HTTPS_PROXY_CERT;
const listenPort = Number(process.env.SMOKE_HTTPS_PROXY_PORT ?? "3132");
const upstreamPort = Number(process.env.SMOKE_HTTP_UPSTREAM_PORT ?? "3131");

if (!keyPath || !certPath) {
  throw new Error("SMOKE_HTTPS_PROXY_KEY and SMOKE_HTTPS_PROXY_CERT are required");
}
if (!Number.isInteger(listenPort) || !Number.isInteger(upstreamPort)) {
  throw new Error("HTTPS proxy and upstream ports must be integers");
}

const server = createServer(
  { key: readFileSync(keyPath), cert: readFileSync(certPath) },
  (incoming, outgoing) => {
    if (incoming.url === "/__proxy_health") {
      outgoing.writeHead(200, { "content-type": "application/json" });
      outgoing.end(JSON.stringify({ status: "ok" }));
      return;
    }

    const upstream = request(
      {
        host: "127.0.0.1",
        port: upstreamPort,
        method: incoming.method,
        path: incoming.url,
        headers: {
          ...incoming.headers,
          host: `localhost:${listenPort}`,
          "x-forwarded-host": incoming.headers.host ?? `localhost:${listenPort}`,
          "x-forwarded-proto": "https",
        },
      },
      (response) => {
        outgoing.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(outgoing);
      },
    );
    upstream.on("error", (error) => {
      outgoing.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
      outgoing.end(`HTTPS test proxy upstream error: ${error.message}`);
    });
    incoming.pipe(upstream);
  },
);

server.listen(listenPort, "127.0.0.1", () => {
  process.stdout.write(`HTTPS test proxy listening at https://localhost:${listenPort}\n`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.close(() => process.exit(0)));
}

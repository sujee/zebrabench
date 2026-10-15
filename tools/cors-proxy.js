#!/usr/bin/env node
// ZebraBench — local CORS/Origin-stripping proxy.
//
// Some OpenAI-compatible endpoints refuse browser-origin requests. api.ifm.ai is
// the example that motivated this: it returns 403 "The model ... is not
// available." to any request carrying an Origin header, and no origin value is
// allowlisted. A browser can never avoid sending Origin (it is a forbidden
// header, and `mode: "no-cors"` yields an unreadable response), so the request
// has to leave the browser through something that removes it.
//
// This proxy does exactly that, and nothing else:
//   browser  ->  http://localhost:PORT/v1/...   (Origin stripped here)
//            ->  https://<target>/v1/...
//
// It listens on localhost only and forwards the Authorization header untouched,
// so your API key goes straight to the target. Streams (SSE) pass through
// unbuffered, which is what keeps TTFT and tok/s honest.
//
// Usage:
//   node tools/cors-proxy.js --target https://api.ifm.ai --port 8787
//   node tools/cors-proxy.js --target https://api.openai.com --port 8787
//
// Then in the ZebraBench connection form use:
//   endpoint: http://localhost:8787/v1
//
// Zero dependencies; requires Node 18+.

const http = require("node:http");
const { URL } = require("node:url");

function parseArgs(argv) {
  const options = { target: "https://api.ifm.ai", port: 8787, host: "127.0.0.1", allowOrigins: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--target" || arg === "--port" || arg === "--host" || arg === "--allow-origin") {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`Missing value for ${arg}`);
      i += 1;
      if (arg === "--port") options.port = Number(value);
      else if (arg === "--allow-origin") options.allowOrigins.push(value);
      else options[arg.slice(2)] = value;
    } else throw new Error(`Unknown option ${arg}`);
  }
  return options;
}

// Headers that describe the browser's connection, not the request. Origin and
// Referer are the whole point of the proxy; the rest are hop-by-hop or would
// describe the wrong connection. Host and Content-Length are set by fetch.
const DROP_REQUEST_HEADERS = new Set([
  "origin", "referer", "host", "content-length", "connection", "keep-alive",
  "proxy-connection", "transfer-encoding", "upgrade", "accept-encoding",
]);

// Headers the browser must be allowed to send cross-origin.
const ALLOW_HEADERS = "Authorization,Content-Type,Accept,X-Request-Id,X-Session-Id";

function corsHeaders(request) {
  return {
    "Access-Control-Allow-Origin": request.headers.origin ?? "*",
    "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": request.headers["access-control-request-headers"] ?? ALLOW_HEADERS,
    "Access-Control-Expose-Headers": "Content-Type",
    "Access-Control-Max-Age": "600",
    // Chrome's Private Network Access check: a page on the public internet
    // (https://<user>.github.io) reaching a loopback address is a
    // "public -> local" request, which needs an explicit opt-in on the
    // preflight response. Harmless when the browser does not ask.
    "Access-Control-Allow-Private-Network": "true",
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log([
      "Usage: node tools/cors-proxy.js [--target https://api.ifm.ai] [--port 8787] [--host 127.0.0.1]",
      "       [--allow-origin https://you.github.io]   (repeatable; default: any origin)",
      "",
      "Forwards browser requests to --target with the Origin header removed.",
      "Point the ZebraBench connection form at http://localhost:<port>/v1",
    ].join("\n"));
    return 0;
  }

  const target = new URL(options.target);
  const targetBase = target.origin + target.pathname.replace(/\/+$/, "");

  const server = http.createServer(async (request, response) => {
    const cors = corsHeaders(request);
    const origin = request.headers.origin;

    // Optional hardening: only serve the origin(s) you name. Without this the
    // proxy helps any page that finds it — convenient, and low risk because the
    // browser sends its own key, but easy to lock down.
    if (options.allowOrigins.length > 0 && origin && !options.allowOrigins.includes(origin)) {
      response.writeHead(403, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: { message: `Origin ${origin} is not allowed by this proxy.` } }));
      return;
    }

    // Preflight: the browser asks before it sends anything real.
    if (request.method === "OPTIONS") {
      response.writeHead(204, cors);
      response.end();
      return;
    }

    const url = `${targetBase}${request.url}`;
    const headers = {};
    for (const [name, value] of Object.entries(request.headers)) {
      if (DROP_REQUEST_HEADERS.has(name.toLowerCase())) continue;
      headers[name] = value;
    }
    headers["accept-encoding"] = "identity";

    // Read the request body up front: benchmark bodies are small, and this
    // keeps the upstream call a single fetch with a known length.
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;

    try {
      // If the browser goes away (the app's Stop button aborts the fetch, or the
      // user navigates), stop the upstream request too. Without this the proxy
      // would keep streaming from the provider and keep spending the caller's
      // quota on a run nobody is reading.
      const upstreamController = new AbortController();
      response.on("close", () => {
        if (!response.writableEnded) upstreamController.abort();
      });

      const upstream = await fetch(url, {
        method: request.method, headers, body, signal: upstreamController.signal,
      });
      const responseHeaders = { ...cors, "Content-Type": upstream.headers.get("content-type") ?? "application/json" };
      const cacheControl = upstream.headers.get("cache-control");
      if (cacheControl) responseHeaders["Cache-Control"] = cacheControl;
      response.writeHead(upstream.status, responseHeaders);

      if (!upstream.body) {
        response.end();
        return;
      }
      // Unbuffered pass-through so streaming timings stay accurate.
      for await (const chunk of upstream.body) {
        response.write(Buffer.from(chunk));
      }
      response.end();
    } catch (error) {
      if (error.name === "AbortError") return; // client hung up; nothing to answer
      response.writeHead(502, { ...cors, "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: { message: `Proxy could not reach ${url}: ${error.message}` } }));
    }
  });

  server.listen(options.port, options.host, () => {
    console.log(`Proxying http://${options.host}:${options.port} -> ${targetBase}`);
    console.log(`Origin header removed on the way out.`);
    console.log(`In ZebraBench, set the endpoint to http://localhost:${options.port}/v1`);
  });
  return 0;
}

main()
  .then((code) => { process.exitCode = code; })
  .catch((error) => {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  });

#!/usr/bin/env node
// ZebraBench — Speed Test, CLI.
//
// Runs the same Speed Test the browser page runs, but from a terminal. It loads
// the shipped js/bench-utils.js and js/model-loader.js into a VM context with
// Node's fetch, so the request body, the streaming measurement, and the run
// summary come from the same code the app uses — no second implementation to
// drift. Only the option surface differs: flags here, form fields there.
//
// Why it exists: some OpenAI-compatible endpoints refuse browser-origin calls.
// api.ifm.ai, for example, returns 403 "The model ... is not available." to any
// request carrying an Origin header, so it can only be benchmarked off-browser.
//
// Usage:
//   node tools/speed-cli.js --endpoint https://api.ifm.ai/v1 --model IFM/K2-Horizon-375B-A23B
//   node tools/speed-cli.js --provider openai --model gpt-6-luna --runs 5
//   node tools/speed-cli.js --endpoint https://api.ifm.ai/v1 --list
//
// Options:
//   --endpoint URL      API base URL or full /chat/completions URL (or --provider)
//   --provider NAME     Use an endpoint preset from js/presets.js (openai, nebius, ...)
//   --model ID          Model id to benchmark; repeat for several models
//   --list              List the models the endpoint returns, then exit
//   --key VALUE         API key (prefer --key-env so it never lands in history)
//   --key-env NAME      .env variable holding the key (default: inferred)
//   --runs N            Measured runs per model (default 10, matching the app)
//   --concurrency N     Concurrent requests (default 1; the app's form defaults to 3)
//   --max-tokens N      Cap on completion length (default 1024)
//   --min-tokens N      Floor on completion length (default 1024)
//   --temperature N     Sampling temperature (default 0)
//   --timeout SECONDS   Per-request timeout (default 120)
//   --prompt TEXT       Prompt text (default: the app's Speed Test prompt)
//   --no-disable-thinking  Keep reasoning on (the app sends it off by default)
//   --json              Emit the results as JSON instead of tables
//
// Zero dependencies; requires Node 18+ for global fetch.

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const projectRoot = path.join(__dirname, "..");

// The app's Speed Test prompt (index.html #speed-prompt).
const DEFAULT_PROMPT = `Output lowercase English words separated by single spaces.

Do not use punctuation, numbers, headings, explanations, or line breaks.
Begin immediately.
Continue generating words without stopping or concluding until the generation is stopped externally.`;

// --- Option parsing -------------------------------------------------------

function parseArgs(argv) {
  const options = { models: [], list: false, json: false, disableThinking: true };
  const numeric = new Set(["runs", "concurrency", "max-tokens", "min-tokens", "temperature", "timeout"]);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--list") options.list = true;
    else if (arg === "--json") options.json = true;
    else if (arg === "--no-disable-thinking") options.disableThinking = false;
    else if (arg.startsWith("--")) {
      const name = arg.slice(2);
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`Missing value for ${arg}`);
      }
      i += 1;
      if (name === "model") options.models.push(value);
      else if (name === "endpoint") options.endpoint = value;
      else if (name === "provider") options.provider = value;
      else if (name === "key") options.key = value;
      else if (name === "key-env") options.keyEnv = value;
      else if (name === "prompt") options.prompt = value;
      else if (numeric.has(name)) options[name.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = Number(value);
      else throw new Error(`Unknown option ${arg}`);
    } else {
      throw new Error(`Unexpected argument ${arg}`);
    }
  }
  return options;
}

function usage() {
  const text = fs.readFileSync(__filename, "utf8");
  return text.slice(text.indexOf("// Usage:"), text.indexOf("// Zero dependencies")).replace(/^\/\/ ?/gm, "");
}

// --- Environment ---------------------------------------------------------

// Reads a key out of .env without adding a dependency (see AGENTS.md).
function readEnvKey(name) {
  const envPath = path.join(projectRoot, ".env");
  if (!fs.existsSync(envPath)) return null;
  const text = fs.readFileSync(envPath, "utf8");
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    if (line.slice(0, eq).trim() === name) {
      return line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    }
  }
  return null;
}

// One OpenCode account key serves both the Go subscription and the
// pay-as-you-go Console, so both providers read the shared key.
const PROVIDER_KEY_ENV_ALIASES = {
  opencodego: "OPENCODE_API_KEY",
  opencodezen: "OPENCODE_API_KEY",
};

function inferKeyEnv(endpoint, provider) {
  if (provider && provider !== "custom") {
    return PROVIDER_KEY_ENV_ALIASES[provider]
      ?? `${provider.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_API_KEY`;
  }
  const host = (() => {
    try { return new URL(endpoint).hostname; } catch { return ""; }
  })();
  if (host.endsWith("opencode.ai")) return "OPENCODE_API_KEY";
  if (host.endsWith("api.ifm.ai")) return "IFM_API_KEY";
  if (host.endsWith("api.openai.com")) return "OPENAI_API_KEY";
  if (host.endsWith("tokenfactory.nebius.com")) return "NEBIUS_API_KEY";
  if (host.endsWith("api.together.ai")) return "TOGETHERAI_API_KEY";
  return null;
}

// --- Shipped code in a VM -------------------------------------------------

// bench-utils.js and model-loader.js are classic scripts that expect browser
// globals. The stubs below are the same ones tests/model-loader.test.js uses.
function loadShippedCode() {
  const diskFetch = (url, init) => {
    const name = String(url);
    if (!/^https?:/i.test(name) && fs.existsSync(path.join(projectRoot, name))) {
      const body = fs.readFileSync(path.join(projectRoot, name), "utf8");
      return Promise.resolve({
        ok: true, status: 200, statusText: "OK",
        text: () => Promise.resolve(body),
        json: () => Promise.resolve(JSON.parse(body)),
      });
    }
    return fetch(url, init);
  };

  const context = vm.createContext({
    AbortController, Blob, DOMException, Headers, ReadableStream, Response,
    TextDecoder, URL, clearTimeout, console, performance, setTimeout, fetch: diskFetch,
    document: { createElement: () => ({ style: {}, append() {}, remove() {}, setAttribute() {} }) },
    localStorage: { getItem: () => null, setItem: () => {} },
  });

  vm.runInContext(fs.readFileSync(path.join(projectRoot, "js", "bench-utils.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(projectRoot, "js", "presets.js"), "utf8"), context);
  vm.runInContext(`${fs.readFileSync(path.join(projectRoot, "js", "model-loader.js"), "utf8")}
this.__shipped = {
  buildChatCompletionsUrl, buildApiHeaders, stripBlankFields, runStreamingChatCompletion,
  summarizeRuns, splitCompletionTokens, runWithConcurrency, HttpError,
  fetchProviderModels, loadModelReference, enrichModels, providerCatalogFile, getModelModalities,
  endpointPresets,
};`, context);
  return context.__shipped;
}

// Mirrors buildBenchmarkRequestBody() in js/speed-test1.js. Speed Test 1 on the
// page builds this body and hands it to runStreamingChatCompletion, which is the
// same function the CLI calls.
function buildSpeedRequestBody(modelId, config, includeUsage, provider) {
  const outputLimitField = provider === "openai" ? "max_completion_tokens" : "max_tokens";
  const body = {
    model: modelId,
    messages: [{ role: "user", content: config.prompt }],
    stream: true,
    top_p: 1,
    temperature: config.temperature,
    min_tokens: config.minTokens,
    [outputLimitField]: config.maxTokens,
  };
  if (includeUsage) body.stream_options = { include_usage: true };
  if (config.disableThinking) body.chat_template_kwargs = { enable_thinking: false };
  return body;
}

// Mirrors runBenchmarkSequence()'s warm-up: one unmeasured run, with a retry
// that drops stream_options if the endpoint rejects it with a 400.
async function warmUp(shipped, modelId, config, signal, connection) {
  try {
    await runOnce(shipped, modelId, config, signal, connection, true, "warmup");
    return true;
  } catch (error) {
    if (!(error instanceof shipped.HttpError) || error.status !== 400) throw error;
    await runOnce(shipped, modelId, config, signal, connection, false, "warmup-fallback");
    return false;
  }
}

function runOnce(shipped, modelId, config, signal, connection, includeUsage, runLabel) {
  return shipped.runStreamingChatCompletion({
    modelId,
    config,
    outerSignal: signal,
    runLabel,
    connection,
    body: buildSpeedRequestBody(modelId, config, includeUsage, connection.provider),
    logName: "Speed CLI",
    captureExchange: false,
    liveState: null,
  });
}

// --- Formatting -----------------------------------------------------------

const pad = (value, width, right = false) => {
  const text = String(value);
  return right ? text.padStart(width) : text.padEnd(width);
};

const fixed = (value, digits = 1) => (Number.isFinite(value) ? value.toFixed(digits) : "-");
const integer = (value) => (Number.isFinite(value) ? String(Math.round(value)) : "-");

function printTable(headers, rows, align = []) {
  const widths = headers.map((header, index) => Math.max(
    header.length,
    ...rows.map((row) => String(row[index] ?? "").length),
  ));
  const line = (cells) => cells
    .map((cell, index) => pad(cell, widths[index], align[index] === "right"))
    .join("  ")
    .trimEnd();
  console.log(line(headers));
  console.log(widths.map((width) => "-".repeat(width)).join("  "));
  rows.forEach((row) => console.log(line(row)));
}

// --- Commands -------------------------------------------------------------

async function listModels(shipped, connection) {
  const returned = await shipped.fetchProviderModels(
    connection.endpoint, connection.provider, connection.apiKey,
  );
  const reference = await shipped.loadModelReference(connection.provider);
  const { models, skippedEmbeddings, skippedNonText, crossReferenced } = shipped.enrichModels(
    returned, reference,
  );

  const rows = crossReferenced.map((row) => {
    const reason = row.isEmbedding ? "embedding" : row.isNonChat ? "non-chat"
      : !row.isTextModel ? `${row.inputModalities.join("+")}->${row.outputModalities.join("+")}`
      : "kept";
    return [
      row.modelId,
      row.name ?? "-",
      row.contextWindow ? `${Math.round(row.contextWindow / 1024)}K` : "-",
      row.releaseDate ?? "-",
      row.aaIndex ?? "-",
      reason,
    ];
  });
  printTable(
    ["model", "name", "context", "released", "AA", "status"],
    rows,
  );
  console.log(`\n${returned.length} returned · ${models.length} benchmarkable · ` +
    `${skippedEmbeddings} embedding · ${skippedNonText} non-chat`);
  return models;
}

async function benchmarkModel(shipped, record, config, signal, connection) {
  const startedAt = Date.now();
  const runs = [];
  const errors = [];

  const usedUsage = await warmUp(shipped, record.modelId, config, signal, connection);

  const slots = Array.from({ length: config.runs }, (_, index) => index + 1);
  await shipped.runWithConcurrency(slots, config.concurrency, async (index) => {
    if (signal.aborted) return;
    try {
      const stream = await runOnce(
        shipped, record.modelId, config, signal, connection, usedUsage, `run-${index}`,
      );
      const { reasoningTokens, visibleOutputTokens } = shipped.splitCompletionTokens(
        stream.measurement.completionTokens,
        stream.reasoningText.length,
        stream.outputText.length,
      );
      runs.push({
        index,
        ...stream.measurement,
        reasoningTokens,
        answerTokens: visibleOutputTokens,
      });
    } catch (error) {
      errors.push(`run ${index}: ${error.message}`);
    }
  });

  runs.sort((left, right) => left.index - right.index);
  const summary = shipped.summarizeRuns(runs);
  const reasoningRuns = runs.filter((run) => run.reasoningTokens > 0).length;

  return {
    record,
    runs,
    errors,
    summary,
    reasoningRuns,
    totalMs: Date.now() - startedAt,
    totalTokens: runs.reduce((sum, run) => sum + (run.totalTokens ?? 0), 0),
  };
}

// --- Main -----------------------------------------------------------------

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    return 0;
  }
  const shipped = loadShippedCode();

  const provider = options.provider ?? (options.endpoint ? "custom" : null);
  let endpoint = options.endpoint;
  if (!endpoint) {
    const preset = provider ? shipped.endpointPresets[provider] : null;
    if (!preset) throw new Error("Provide --endpoint URL or a --provider with a known preset.");
    endpoint = preset.endpoint;
  }

  const keyEnv = options.keyEnv ?? inferKeyEnv(endpoint, provider);
  const apiKey = options.key ?? (keyEnv ? readEnvKey(keyEnv) : null);
  if (!apiKey) {
    // Behind the local proxy the endpoint is localhost, so the upstream host
    // that would name the key is hidden; ask for it explicitly.
    const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])$/.test((() => {
      try { return new URL(endpoint).hostname; } catch { return ""; }
    })());
    const hint = isLocal ? " Behind the CORS proxy the target is hidden, so name the key: --key-env IFM_API_KEY." : "";
    throw new Error(keyEnv
      ? `No API key found. Set ${keyEnv} in .env, or pass --key/--key-env.${hint}`
      : `No API key found. Pass --key or --key-env NAME.${hint}`);
  }

  const connection = { endpoint, apiKey, provider };
  console.log(`Endpoint: ${shipped.buildChatCompletionsUrl(endpoint)}`);
  console.log(`Provider: ${provider ?? "-"} · key from ${options.key ? "--key" : `${keyEnv} in .env`}`);

  const reference = await shipped.loadModelReference(provider);

  if (options.list) {
    await listModels(shipped, connection);
    return 0;
  }

  const modelIds = options.models.length > 0
    ? options.models
    : (await listModels(shipped, connection)).map((model) => model.modelId);
  if (modelIds.length === 0) throw new Error("No models to benchmark.");

  const config = {
    prompt: options.prompt ?? DEFAULT_PROMPT,
    runs: options.runs ?? 10,
    concurrency: options.concurrency ?? 1,
    minTokens: options.minTokens ?? 1024,
    maxTokens: options.maxTokens ?? 1024,
    temperature: options.temperature ?? 0,
    disableThinking: options.disableThinking,
    timeoutMs: (options.timeout ?? 120) * 1000,
    logToConsole: false,
  };

  const controller = new AbortController();
  process.on("SIGINT", () => {
    controller.abort();
    console.error("\nAborted.");
  });

  console.log(`Runs: ${config.runs} (+1 warm-up) · concurrency ${config.concurrency} · ` +
    `max_tokens ${config.maxTokens} · temperature ${config.temperature}`);

  const results = [];
  for (const modelId of modelIds) {
    if (controller.signal.aborted) break;
    const record = shipped.enrichModels([{ id: modelId }], reference).crossReferenced[0]
      ?? { modelId };
    console.log(`\n=== ${modelId}${record.name ? ` (${record.name})` : ""} ===`);
    const result = await benchmarkModel(shipped, record, config, controller.signal, connection);
    results.push(result);

    if (result.runs.length === 0) {
      console.log(`No successful runs.`);
    } else {
      printTable(
        ["run", "TTFT ms", "e2e ms", "out tok", "tok/s", "answer tok", "reasoning tok"],
        result.runs.map((run) => [
          run.index,
          fixed(run.ttftMs),
          fixed(run.endToEndLatencyMs),
          integer(run.completionTokens),
          fixed(run.tokensPerSecond, 2),
          integer(run.answerTokens),
          integer(run.reasoningTokens),
        ]),
        [null, "right", "right", "right", "right", "right", "right"],
      );
      const { summary } = result;
      printTable(
        ["runs", "TTFT p50", "TTFT p95", "tok/s min", "tok/s p50", "tok/s max", "e2e p50", "e2e p95", "out tok"],
        [[
          result.runs.length,
          fixed(summary.ttftMedian),
          fixed(summary.ttftP95),
          fixed(summary.tpsMin, 2),
          fixed(summary.tpsMedian, 2),
          fixed(summary.tpsMax, 2),
          fixed(summary.e2eMedian),
          fixed(summary.e2eP95),
          integer(result.totalTokens),
        ]],
        [null, "right", "right", "right", "right", "right", "right", "right", "right"],
      );
      if (result.reasoningRuns > 0) {
        console.log(`Note: ${result.reasoningRuns}/${result.runs.length} runs emitted reasoning ` +
          `content; tok/s and TTFT include it (same warning the page logs).`);
      }
    }
    result.errors.forEach((error) => console.log(`Error: ${error}`));
  }

  if (options.json) {
    console.log(JSON.stringify(results.map((result) => ({
      modelId: result.record.modelId,
      name: result.record.name ?? null,
      runs: result.runs.length,
      errors: result.errors,
      summary: result.summary,
      totalTokens: result.totalTokens,
      totalMs: result.totalMs,
    })), null, 2));
  }
  return results.some((result) => result.errors.length > 0) ? 1 : 0;
}

main()
  .then((code) => { process.exitCode = code; })
  .catch((error) => {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  });

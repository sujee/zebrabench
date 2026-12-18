const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  DEFAULT_MAX_AGE_HOURS,
  SOURCES,
  loadArtificialAnalysisModel,
  loadSource,
  parseArtificialAnalysis,
  parseArtificialAnalysisIndexVersion,
  parseArtificialAnalysisModelList,
  parseModelsDev,
  readManifest,
  summarizeArtificialAnalysis,
} = require("../tools/catalog-sources.js");

const HOUR_MS = 60 * 60 * 1000;

function makeCache() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zebrabench-catalog-cache-"));
  return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// A controllable clock: tests move it forward instead of waiting.
function makeClock(start = Date.parse("2026-12-17T20:00:00Z")) {
  const clock = { now: start };
  return { clock, now: () => clock.now };
}

const online = (status, body, headers = {}) => async () => new Response(body, { status, headers });
const offline = async () => { throw new Error("getaddrinfo ENOTFOUND example.invalid"); };
const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");

const modelsDevBody = JSON.stringify({
  nebius: { id: "nebius", models: { "zai-org/GLM-5.3": { id: "zai-org/GLM-5.3", name: "GLM-5.3" } } },
});

// --- Cache behavior -------------------------------------------------------

test("a missing cache downloads the source and records the manifest", async () => {
  const { dir, cleanup } = makeCache();
  try {
    const calls = [];
    const result = await loadSource("modelsDev", {
      cacheDir: dir,
      fetchImpl: async (url, init) => {
        calls.push({ url: String(url), ifNoneMatch: init.headers.get("if-none-match") });
        return new Response(modelsDevBody, { status: 200, headers: { etag: '"v1"' } });
      },
      now: makeClock().now,
    });

    assert.equal(result.status, "downloaded");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, SOURCES.modelsDev.url);
    assert.equal(calls[0].ifNoneMatch, null, "a first download sends no validator");
    assert.equal(result.meta.etag, '"v1"');
    assert.equal(result.meta.sha256, sha256(modelsDevBody));
    assert.equal(result.meta.bytes, modelsDevBody.length);
    assert.equal(result.meta.fetchedAt, "2026-12-17T20:00:00.000Z");
    assert.equal(result.text, modelsDevBody);
    assert.equal(result.data.length, 1);

    const manifest = readManifest(dir);
    assert.equal(manifest.sources.modelsDev.url, SOURCES.modelsDev.url);
    assert.equal(fs.readFileSync(path.join(dir, SOURCES.modelsDev.file), "utf8"), modelsDevBody);
  } finally {
    cleanup();
  }
});

test("a fresh cache is reused without a network request", async () => {
  const { dir, cleanup } = makeCache();
  try {
    const { clock, now } = makeClock();
    const first = await loadSource("modelsDev", { cacheDir: dir, fetchImpl: online(200, modelsDevBody, { etag: '"v1"' }), now });
    assert.equal(first.status, "downloaded");

    clock.now += DEFAULT_MAX_AGE_HOURS * HOUR_MS - HOUR_MS;
    const second = await loadSource("modelsDev", {
      cacheDir: dir,
      fetchImpl: async () => { throw new Error("the network must not be used for a fresh cache"); },
      now,
    });
    assert.equal(second.status, "cache");
    assert.equal(second.text, modelsDevBody);
    assert.equal(second.meta.fetchedAt, first.meta.fetchedAt);
  } finally {
    cleanup();
  }
});

test("a stale cache is revalidated and a 304 keeps the cached copy", async () => {
  const { dir, cleanup } = makeCache();
  try {
    const { clock, now } = makeClock();
    await loadSource("modelsDev", { cacheDir: dir, fetchImpl: online(200, modelsDevBody, { etag: '"v1"' }), now });

    clock.now += (DEFAULT_MAX_AGE_HOURS + 1) * HOUR_MS;
    const validators = [];
    const result = await loadSource("modelsDev", {
      cacheDir: dir,
      fetchImpl: async (url, init) => {
        validators.push(init.headers.get("if-none-match"));
        return new Response(null, { status: 304, headers: { etag: '"v1"' } });
      },
      now,
    });

    assert.deepEqual(validators, ['"v1"'], "the revalidation sends the stored ETag");
    assert.equal(result.status, "revalidated");
    assert.equal(result.text, modelsDevBody);
    assert.equal(result.meta.fetchedAt, "2026-12-17T20:00:00.000Z", "304 keeps the content date");
    assert.equal(result.meta.checkedAt, new Date(clock.now).toISOString(), "304 records the check time");
  } finally {
    cleanup();
  }
});

test("a changed source replaces the cached copy", async () => {
  const { dir, cleanup } = makeCache();
  try {
    const { clock, now } = makeClock();
    await loadSource("modelsDev", { cacheDir: dir, fetchImpl: online(200, modelsDevBody, { etag: '"v1"' }), now });
    const nextBody = JSON.stringify({ nebius: { models: { a: { id: "a" }, b: { id: "b" } } } });

    clock.now += (DEFAULT_MAX_AGE_HOURS + 1) * HOUR_MS;
    const result = await loadSource("modelsDev", { cacheDir: dir, fetchImpl: online(200, nextBody, { etag: '"v2"' }), now });

    assert.equal(result.status, "downloaded");
    assert.equal(result.meta.etag, '"v2"');
    assert.equal(result.meta.sha256, sha256(nextBody));
    assert.equal(result.data.length, 2);
    assert.equal(fs.readFileSync(path.join(dir, SOURCES.modelsDev.file), "utf8"), nextBody);
    assert.equal(fs.readdirSync(dir).includes("models-dev.json.tmp"), false, "no temporary file is left behind");
  } finally {
    cleanup();
  }
});

test("refresh forces a revalidation of a fresh cache", async () => {
  const { dir, cleanup } = makeCache();
  try {
    const fetchImpl = online(200, modelsDevBody, { etag: '"v1"' });
    await loadSource("modelsDev", { cacheDir: dir, fetchImpl, now: makeClock().now });

    const result = await loadSource("modelsDev", {
      cacheDir: dir,
      refresh: true,
      fetchImpl: async () => new Response(null, { status: 304 }),
      now: makeClock().now,
    });
    assert.equal(result.status, "revalidated");
  } finally {
    cleanup();
  }
});

test("a failed download falls back to the stale copy with a warning", async () => {
  const { dir, cleanup } = makeCache();
  try {
    const { clock, now } = makeClock();
    await loadSource("modelsDev", { cacheDir: dir, fetchImpl: online(200, modelsDevBody, { etag: '"v1"' }), now });

    clock.now += (DEFAULT_MAX_AGE_HOURS + 1) * HOUR_MS;
    const result = await loadSource("modelsDev", { cacheDir: dir, fetchImpl: offline, now });

    assert.equal(result.status, "stale-cache");
    assert.match(result.warning, /Unable to download https:\/\/models\.dev\/api\.json/);
    assert.match(result.warning, /ENOTFOUND/);
    assert.equal(result.text, modelsDevBody);
  } finally {
    cleanup();
  }
});

test("a failed download without a cached copy throws", async () => {
  const { dir, cleanup } = makeCache();
  try {
    await assert.rejects(
      loadSource("modelsDev", { cacheDir: dir, fetchImpl: offline, now: makeClock().now }),
      /Unable to download https:\/\/models\.dev\/api\.json.*ENOTFOUND/,
    );
    assert.deepEqual(readManifest(dir).sources, {}, "a failed download writes no manifest entry");
  } finally {
    cleanup();
  }
});

test("a cache file that no longer matches its manifest hash is downloaded again", async () => {
  const { dir, cleanup } = makeCache();
  try {
    const { now } = makeClock();
    await loadSource("modelsDev", { cacheDir: dir, fetchImpl: online(200, modelsDevBody, { etag: '"v1"' }), now });
    fs.writeFileSync(path.join(dir, SOURCES.modelsDev.file), '{"tampered":true}');

    const result = await loadSource("modelsDev", {
      cacheDir: dir,
      fetchImpl: online(200, modelsDevBody, { etag: '"v1"' }),
      now,
    });
    assert.equal(result.status, "downloaded");
    assert.equal(result.text, modelsDevBody);
  } finally {
    cleanup();
  }
});

test("an unknown source name is rejected", async () => {
  const { dir, cleanup } = makeCache();
  try {
    await assert.rejects(loadSource("huggingface", { cacheDir: dir }), /Unknown source huggingface/);
  } finally {
    cleanup();
  }
});

// --- Parsers --------------------------------------------------------------

test("parseModelsDev flattens every provider and maps the catalog fields", () => {
  const models = parseModelsDev({
    nebius: {
      models: {
        "zai-org/GLM-5.3": {
          id: "zai-org/GLM-5.3",
          name: "GLM-5.3",
          canonical_model_id: "zhipuai/glm-5.3",
          release_date: "2026-08-14",
          limit: { context: 1048576, output: 131072 },
          cost: { input: 1.4, output: 4.4, cache_read: 0.26 },
          modalities: { input: ["text"], output: ["text"] },
        },
      },
    },
    openai: {
      models: {
        // No `id` field: the map key is the id. No `cost`: the prices stay null.
        "gpt-5.4": { name: "GPT-5.4", release_date: "2026-03-05", limit: { context: 1050000 }, modalities: { input: ["text", "image"], output: ["text"] } },
      },
    },
  });

  assert.equal(models.length, 2);
  assert.deepEqual(models[0], {
    provider: "nebius",
    id: "zai-org/GLM-5.3",
    canonicalId: "zhipuai/glm-5.3",
    name: "GLM-5.3",
    releaseDate: "2026-08-14",
    contextTokens: 1048576,
    outputTokens: 131072,
    inputModalities: ["text"],
    outputModalities: ["text"],
    inputPrice: 1.4,
    outputPrice: 4.4,
    cacheReadPrice: 0.26,
    cacheWritePrice: null,
  });
  assert.equal(models[1].id, "gpt-5.4");
  assert.equal(models[1].canonicalId, null);
  assert.equal(models[1].inputPrice, null);
  assert.equal(models[1].outputTokens, null);
  assert.deepEqual(models[1].inputModalities, ["text", "image"]);
});

test("parseModelsDev rejects a payload without models", () => {
  assert.throws(() => parseModelsDev([]), /models\.dev: expected an object keyed by provider/);
  assert.throws(() => parseModelsDev({ nebius: { models: {} } }), /models\.dev: the payload lists no models/);
});

// Builds a page that embeds `rows` the way the Artificial Analysis site does:
// a Next.js flight payload inside self.__next_f.push([1, "..."]).
function buildAaPage(rows, { leading = [] } = {}) {
  const flight = [
    ...leading,
    `9f:["$","$L23",null,{"initialModels":${JSON.stringify(rows)}}]`,
  ].join("\n");
  return `<html><script>self.__next_f.push([1,${JSON.stringify(flight)}])</script></html>`;
}

const aaRow = (overrides = {}) => ({
  id: "cd684ea4",
  slug: "glm-5-3",
  name: "GLM-5.3 (Max)",
  shortName: "GLM-5.3 (max)",
  suffix: "Max",
  deprecated: false,
  isReasoning: true,
  isOpenWeights: true,
  parameters: 753,
  contextWindowTokens: 1000000,
  intelligenceIndex: 31.5523717428719,
  releaseDate: "2026-08-18",
  release: { slug: "glm-5-3", name: "GLM-5.3" },
  price1mInputTokens: 1.4,
  price1mOutputTokens: 4.4,
  cacheHitPrice: 0.26,
  cacheWritePrice: null,
  modelWeightsSourceUrl: "https://huggingface.co/zai-org/GLM-5.3",
  ...overrides,
});

test("parseArtificialAnalysis extracts the model rows from the embedded payload", () => {
  const html = buildAaPage([
    aaRow(),
    aaRow({ id: "cc1e488b", slug: "glm-5-3-low", name: "GLM-5.3 (Low)", suffix: "Low", intelligenceIndex: 23.1079373025379 }),
  ], { leading: ['b:I[450910,["$2","$3"],"$a"]', "1:[\"$\",\"$L1\",null,{\"modelCount\":213}]"] });

  const rows = parseArtificialAnalysis(html);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    slug: "glm-5-3",
    variantSlug: "glm-5-3",
    name: "GLM-5.3 (Max)",
    suffix: "Max",
    releaseName: "GLM-5.3",
    releaseDate: "2026-08-18",
    deprecated: false,
    intelligenceIndex: 31.5523717428719,
    parameters: 753,
    contextTokens: 1000000,
    isOpenWeights: true,
    inputPrice: 1.4,
    outputPrice: 4.4,
    cacheHitPrice: 0.26,
    cacheWritePrice: null,
    weightsUrl: "https://huggingface.co/zai-org/GLM-5.3",
  });
  assert.equal(rows[1].slug, "glm-5-3", "a variant row keeps the release slug");
  assert.equal(rows[1].variantSlug, "glm-5-3-low");
});

test("parseArtificialAnalysis reads a leaderboard row that has no row-level slug", () => {
  const { slug, ...leaderboardRow } = aaRow();
  const rows = parseArtificialAnalysis(buildAaPage([leaderboardRow]));
  assert.equal(rows[0].slug, "glm-5-3");
  assert.equal(rows[0].variantSlug, null);
});

test("parseArtificialAnalysis fails loudly when the page has no model rows", () => {
  assert.throws(
    () => parseArtificialAnalysis("<html><script>self.__next_f.push([1,\"3:[\\\"$\\\",\\\"$L1\\\"]\"])</script></html>"),
    /Artificial Analysis: no model rows found in the page/,
  );
  assert.throws(() => parseArtificialAnalysis("<html></html>"), /no model rows found/);
});

test("summarizeArtificialAnalysis keeps the highest index across the variants", () => {
  const summary = summarizeArtificialAnalysis([
    { slug: "gpt-oss-120b", variantSlug: "gpt-oss-120b", suffix: "Low", releaseName: "gpt-oss-120b", releaseDate: "2025-08-05", deprecated: false, intelligenceIndex: null, parameters: 117, contextTokens: 131072 },
    { slug: "gpt-oss-120b", variantSlug: "gpt-oss-120b-high", suffix: "High", releaseName: "gpt-oss-120b", releaseDate: "2025-08-05", deprecated: false, intelligenceIndex: 3.81981165137417, parameters: 117, contextTokens: 131072 },
  ]);
  assert.deepEqual(summary, {
    slug: "gpt-oss-120b",
    name: "gpt-oss-120b",
    releaseDate: "2025-08-05",
    deprecated: false,
    intelligenceIndex: 3.81981165137417,
    variants: [
      { slug: "gpt-oss-120b", suffix: "Low", intelligenceIndex: null },
      { slug: "gpt-oss-120b-high", suffix: "High", intelligenceIndex: 3.81981165137417 },
    ],
    parameters: 117,
    contextTokens: 131072,
    weightsUrl: null,
  });
  assert.equal(summarizeArtificialAnalysis([]).intelligenceIndex, null);
});

// --- Index version --------------------------------------------------------

// The leaderboard names its index in an `evaluations` object. Other indexes
// (Progress Index, Decision Index) have labels of the same shape.
const aaVersionRow = '2b:["$","$L40",null,{"evaluations":{"generalEvaluations":[{"name":"Artificial Analysis Intelligence Index v5.0.2","shortName":"Artificial Analysis"}],"headlineIndexes":[{"keywords":["Artificial Analysis Intelligence Index v5.0.2"]},{"keywords":["Artificial Analysis Progress Index v1"]}]}}]';

test("parseArtificialAnalysisIndexVersion reads the version of the Intelligence Index", () => {
  assert.equal(parseArtificialAnalysisIndexVersion(buildAaPage([aaRow()], { leading: [aaVersionRow] })), "5.0.2");
  assert.equal(parseArtificialAnalysisIndexVersion(buildAaPage([aaRow()])), null, "a page without the label gives null");
  const progressOnly = '2b:["$","$L40",null,{"evaluations":{"headlineIndexes":[{"keywords":["Artificial Analysis Progress Index v1"]}]}}]';
  assert.equal(parseArtificialAnalysisIndexVersion(buildAaPage([aaRow()], { leading: [progressOnly] })), null);
});

// --- Model list ------------------------------------------------------------

// The model list of Artificial Analysis names every model, also a model that
// the leaderboard does not list any more (a deprecated model).
test("parseArtificialAnalysisModelList reads the releases of the model list", () => {
  const releases = parseArtificialAnalysisModelList({
    releases: [
      { slug: "glm-5-3", name: "GLM-5.3", deprecated: false, releaseDate: "2026-08-18", modelNames: ["GLM-5.3 (Max)"], creator: { slug: "zai", name: "Z.ai", logo: "/img/logos/zai.svg" } },
      { slug: "qwen3-8-27b", name: "Qwen3.8 27B", deprecated: true, releaseDate: "2026-08-14", creator: { slug: "alibaba", name: "Alibaba" } },
      { name: "A row without a slug is skipped" },
    ],
  });
  assert.deepEqual(releases, [
    { slug: "glm-5-3", name: "GLM-5.3", deprecated: false, releaseDate: "2026-08-18", creatorSlug: "zai", creatorName: "Z.ai", modelNames: ["GLM-5.3 (Max)"] },
    { slug: "qwen3-8-27b", name: "Qwen3.8 27B", deprecated: true, releaseDate: "2026-08-14", creatorSlug: "alibaba", creatorName: "Alibaba", modelNames: [] },
  ]);
  assert.throws(() => parseArtificialAnalysisModelList({}), /Artificial Analysis model list: expected a `releases` array/);
  assert.throws(() => parseArtificialAnalysisModelList({ releases: [] }), /Artificial Analysis model list: the payload lists no models/);
});

test("loadSource reads the Artificial Analysis model list", async () => {
  const { dir, cleanup } = makeCache();
  try {
    const body = JSON.stringify({ releases: [{ slug: "glm-5-3", name: "GLM-5.3", deprecated: false, releaseDate: "2026-08-18" }] });
    const calls = [];
    const result = await loadSource("artificialAnalysisModelList", {
      cacheDir: dir,
      fetchImpl: async (url) => {
        calls.push(String(url));
        return new Response(body, { status: 200 });
      },
      now: makeClock().now,
    });
    assert.deepEqual(calls, ["https://artificialanalysis.ai/api/nav"]);
    assert.equal(result.data.length, 1);
    assert.equal(result.data[0].slug, "glm-5-3");
    assert.equal(result.indexVersion, null);
  } finally {
    cleanup();
  }
});

test("loadSource returns the Artificial Analysis index version of the page", async () => {
  const { dir, cleanup } = makeCache();
  try {
    const html = buildAaPage([aaRow()], { leading: [aaVersionRow] });
    const result = await loadSource("artificialAnalysis", {
      cacheDir: dir,
      fetchImpl: async () => new Response(html, { status: 200 }),
      now: makeClock().now,
    });
    assert.equal(result.indexVersion, "5.0.2");
    assert.equal(result.data.length, 1);
  } finally {
    cleanup();
  }
});

// --- Per-model pages ------------------------------------------------------

test("loadArtificialAnalysisModel caches the page and keeps the rows of that release", async () => {
  const { dir, cleanup } = makeCache();
  try {
    const calls = [];
    const html = buildAaPage([
      aaRow(),
      aaRow({ id: "cc1e488b", slug: "glm-5-3-low", name: "GLM-5.3 (Low)", suffix: "Low", intelligenceIndex: 23.1 }),
      // A chart row for another model that shares the page.
      aaRow({ id: "016154a8", slug: "minimax-m4", name: "MiniMax-M4 (Max)", release: { slug: "minimax-m4", name: "MiniMax-M4" } }),
    ]);
    const fetchImpl = async (url) => {
      calls.push(String(url));
      return new Response(html, { status: 200, headers: { etag: '"page-1"' } });
    };

    const result = await loadArtificialAnalysisModel("glm-5-3", { cacheDir: dir, fetchImpl, now: makeClock().now });
    assert.deepEqual(calls, ["https://artificialanalysis.ai/models/glm-5-3"]);
    assert.equal(result.found, true);
    assert.equal(result.status, "downloaded");
    assert.equal(result.canonicalSlug, "glm-5-3");
    assert.equal(result.rows.length, 2, "rows of other releases are dropped");
    assert.equal(result.rows[1].variantSlug, "glm-5-3-low");

    const again = await loadArtificialAnalysisModel("glm-5-3", {
      cacheDir: dir,
      fetchImpl: async () => { throw new Error("the cached page must be reused"); },
      now: makeClock().now,
    });
    assert.equal(again.found, true);
    assert.equal(again.status, "cache");
    assert.equal(again.rows.length, 2);
    assert.ok(fs.existsSync(path.join(dir, "artificial-analysis-models", "glm-5-3.html")));
  } finally {
    cleanup();
  }
});

test("loadArtificialAnalysisModel follows a renamed slug to the page's own model", async () => {
  const { dir, cleanup } = makeCache();
  try {
    // The catalog still stores the old slug. Artificial Analysis moved the
    // reasoning effort out of the slug, so the page holds kimi-k2-6 rows.
    const html = buildAaPage([
      aaRow({ id: "a1", slug: "kimi-k2-6", name: "Kimi K2.6 (Reasoning)", suffix: "Reasoning", release: { slug: "kimi-k2-6", name: "Kimi K2.6" }, intelligenceIndex: null }),
      aaRow({ id: "a2", slug: "kimi-k2-6-non-reasoning", name: "Kimi K2.6 (Non-reasoning)", suffix: "Non-reasoning", release: { slug: "kimi-k2-6", name: "Kimi K2.6" }, intelligenceIndex: null }),
      aaRow({ id: "016154a8", slug: "minimax-m4", name: "MiniMax-M4 (Max)", release: { slug: "minimax-m4", name: "MiniMax-M4" } }),
    ]);
    const result = await loadArtificialAnalysisModel("kimi-k2-6-non-reasoning", {
      cacheDir: dir,
      fetchImpl: async () => new Response(html, { status: 200 }),
      now: makeClock().now,
    });
    assert.equal(result.found, true);
    assert.equal(result.canonicalSlug, "kimi-k2-6");
    assert.deepEqual(result.rows.map((row) => row.suffix), ["Reasoning", "Non-reasoning"]);
  } finally {
    cleanup();
  }
});

test("loadArtificialAnalysisModel reports a slug that Artificial Analysis does not have", async () => {
  const { dir, cleanup } = makeCache();
  try {
    const result = await loadArtificialAnalysisModel("not-a-model", {
      cacheDir: dir,
      fetchImpl: async () => new Response("<html>404</html>", { status: 404 }),
      now: makeClock().now,
    });
    assert.equal(result.found, false);
    assert.equal(result.status, "not-found");
    assert.equal(result.rows.length, 0);
  } finally {
    cleanup();
  }
});

test("loadArtificialAnalysisModel rejects a slug that is not a page path", async () => {
  const { dir, cleanup } = makeCache();
  try {
    await assert.rejects(
      loadArtificialAnalysisModel("../etc/passwd", { cacheDir: dir, fetchImpl: offline, now: makeClock().now }),
      /Invalid Artificial Analysis slug/,
    );
  } finally {
    cleanup();
  }
});

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  AA_INDEX_FIELD,
  AA_VERSION_FIELD,
  addCatalogModel,
  buildArtificialAnalysisIndex,
  crossCheck,
  describeCandidates,
  findCatalogCandidates,
  loadCatalogs,
  planEntryUpdates,
  summarizeResults,
  writeCatalogs,
} = require("../tools/catalog-check.js");
// A cross-check end to end, with a fake network: the Artificial Analysis
// model page of a slug that the leaderboard does not list is downloaded
// through the injected fetch, so the fallback path runs like it does live.

function makeCache() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zebrabench-cross-check-"));
  return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// A project root with the two catalog files. The shared catalog starts empty;
// a test writes the entries that it needs.
function makeRoot(entries = []) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zebrabench-catalog-root-"));
  fs.mkdirSync(path.join(root, "data"));
  fs.writeFileSync(path.join(root, "data/models-generic.json"), `${JSON.stringify(entries, null, 2)}\n`);
  fs.writeFileSync(path.join(root, "data/models-openai.json"), "[]\n");
  return { root, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

// One Artificial Analysis row in the shape parseArtificialAnalysis() returns.
const aaRow = (overrides = {}) => ({
  slug: "glm-5-3",
  variantSlug: "glm-5-3",
  name: "GLM-5.3 (Max)",
  suffix: "Max",
  releaseName: "GLM-5.3",
  releaseDate: "2026-08-18",
  deprecated: false,
  intelligenceIndex: 31.55,
  parameters: 753,
  contextTokens: 1000000,
  isOpenWeights: true,
  inputPrice: null,
  outputPrice: null,
  cacheHitPrice: null,
  cacheWritePrice: null,
  weightsUrl: null,
  ...overrides,
});

function aaPage(rows) {
  const flight = `9f:["$","$L23",null,{"initialModels":${JSON.stringify(rows)}}]`;
  return `<html><script>self.__next_f.push([1,${JSON.stringify(flight)}])</script></html>`;
}

const rawAaRow = (overrides = {}) => ({
  id: "row-1",
  slug: "glm-5-3",
  name: "GLM-5.3 (Max)",
  suffix: "Max",
  deprecated: false,
  isReasoning: true,
  isOpenWeights: true,
  parameters: 753,
  contextWindowTokens: 1000000,
  intelligenceIndex: 31.55,
  releaseDate: "2026-08-18",
  release: { slug: "glm-5-3", name: "GLM-5.3" },
  price1mInputTokens: null,
  price1mOutputTokens: null,
  cacheHitPrice: null,
  cacheWritePrice: null,
  modelWeightsSourceUrl: null,
  ...overrides,
});

const noNetwork = async () => { throw new Error("The test must not use the network."); };

// Loads the catalogs of a root, cross-checks them, and writes the planned
// entries. The cross-check and the write use the same catalog objects.
async function runWrite(root, sources, options = {}) {
  const catalogs = loadCatalogs(root);
  const results = await crossCheck(catalogs, sources, options);
  return writeCatalogs(catalogs, results, { root });
}

test("crossCheck reads a deprecated model from its model page and keeps the others on the leaderboard", async () => {
  const { dir, cleanup } = makeCache();
  try {
    const catalogs = [
      {
        file: "data/models-generic.json",
        entries: [
          { name: "GLM-5.3", aa_slug: "glm-5-3", [AA_INDEX_FIELD]: 45, [AA_VERSION_FIELD]: "4.0.0", model_id: "zai-org/GLM-5.3", model_release_date: "2026-08-18", context_window_K: 1024, param_count_B: 753 },
          { name: "Kimi K2.6", aa_slug: "kimi-k2-6-non-reasoning", [AA_INDEX_FIELD]: 24, [AA_VERSION_FIELD]: "5.0.2", model_id: "moonshotai/Kimi-K2.6", model_release_date: "2026-04-20", context_window_K: 256, param_count_B: 1000 },
          { name: "No AA data", aa_slug: null, [AA_INDEX_FIELD]: null, [AA_VERSION_FIELD]: null, model_id: "acme/unknown", model_release_date: null, context_window_K: null, param_count_B: null },
        ],
      },
      {
        file: "data/models-openai.json",
        entries: [
          { name: "GPT-5.4 Pro", aa_slug: null, [AA_INDEX_FIELD]: null, [AA_VERSION_FIELD]: null, model_id: "openai/gpt-5.4-pro", model_release_date: "2026-03-05", context_window_K: 1025.390625, param_count_B: null, input_price_per_million_tokens: 30, output_price_per_million_tokens: 180 },
        ],
      },
    ];
    const sources = {
      modelsDev: { data: [
        { provider: "nebius", id: "zai-org/GLM-5.3", canonicalId: "zhipuai/glm-5.3", name: "GLM-5.3", releaseDate: "2026-08-14", contextTokens: 1048576, outputTokens: 131072, inputModalities: ["text"], outputModalities: ["text"], inputPrice: 1.4, outputPrice: 4.4, cacheReadPrice: 0.26, cacheWritePrice: null },
        // A reseller lists an OpenAI model that the OpenAI provider does not
        // list. The reseller row is not an authority.
        { provider: "poe", id: "openai/gpt-5.4-pro", canonicalId: "openai/gpt-5.4-pro", name: "GPT-5.4 Pro", releaseDate: "2026-03-05", contextTokens: 400000, outputTokens: null, inputModalities: ["text", "image"], outputModalities: ["text"], inputPrice: 60, outputPrice: 270, cacheReadPrice: 3, cacheWritePrice: null },
      ] },
      artificialAnalysis: { data: [aaRow()], indexVersion: "5.0.2" },
    };

    const requested = [];
    const results = await crossCheck(catalogs, sources, {
      cacheDir: dir,
      fetchImpl: async (url) => {
        requested.push(String(url));
        return new Response(aaPage([
          rawAaRow({ id: "k1", slug: "kimi-k2-6", name: "Kimi K2.6 (Reasoning)", suffix: "Reasoning", intelligenceIndex: 11, parameters: 1000, contextWindowTokens: 262144, releaseDate: "2026-04-20", release: { slug: "kimi-k2-6", name: "Kimi K2.6" } }),
          rawAaRow({ id: "k2", slug: "kimi-k2-6-non-reasoning", name: "Kimi K2.6 (Non-reasoning)", suffix: "Non-reasoning", intelligenceIndex: null, release: { slug: "kimi-k2-6", name: "Kimi K2.6" } }),
        ]));
      },
    });

    assert.deepEqual(requested, ["https://artificialanalysis.ai/models/kimi-k2-6-non-reasoning"], "only the slug that the leaderboard lacks is downloaded");
    assert.equal(results.length, 4);

    const [glm, kimi, unknown, resold] = results;
    assert.equal(glm.artificialAnalysis.source, "leaderboard");
    assert.equal(glm.modelsDev.provider, "nebius");
    assert.deepEqual(glm.modelsDevProviders, ["nebius"]);
    // The entry has the index of an older snapshot.
    assert.deepEqual(
      glm.findings.filter((finding) => finding.status !== "match").map((finding) => `${finding.field}:${finding.status}`),
      ["model_release_date:differ", `${AA_INDEX_FIELD}:differ`, `${AA_VERSION_FIELD}:differ`],
    );

    // The old slug redirected to the model page of kimi-k2-6.
    assert.equal(kimi.artificialAnalysis.source, "model-page");
    assert.equal(kimi.artificialAnalysis.slug, "kimi-k2-6");
    assert.equal(kimi.artificialAnalysis.requestedSlug, "kimi-k2-6-non-reasoning");
    assert.equal(kimi.artificialAnalysis.summary.intelligenceIndex, 11, "the highest index of the variants");
    assert.deepEqual(
      kimi.findings.filter((finding) => finding.status !== "match").map((finding) => `${finding.field}:${finding.status}`),
      ["model:not-found", `${AA_INDEX_FIELD}:differ`, "aa_slug:differ"],
    );
    assert.equal(kimi.modelsDev, null, "models.dev has no row for this model");
    // Artificial Analysis is the source of the slug: the old slug is replaced
    // by the slug of the model page.
    assert.deepEqual(
      planEntryUpdates(kimi.entry, kimi.modelsDevRow, kimi.artificialAnalysis.summary, { aaVersion: "5.0.2" })
        .filter((change) => change.field === "aa_slug"),
      [{ field: "aa_slug", from: "kimi-k2-6-non-reasoning", to: "kimi-k2-6" }],
    );

    assert.equal(unknown.artificialAnalysis.source, null);
    assert.deepEqual(unknown.findings.map((finding) => `${finding.field}/${finding.source}:${finding.status}`), ["model/models.dev:not-found"]);

    // The reseller row is not an authority: the entry keeps its price.
    assert.equal(resold.modelsDev, null);
    assert.deepEqual(resold.modelsDevProviders, ["poe"]);
    assert.equal(resold.findings.find((finding) => finding.field === "model").note, "models.dev lists this model only for: poe");
    assert.equal(resold.findings.some((finding) => finding.field.includes("price")), false);

    const summary = summarizeResults(results);
    assert.equal(summary.entries, 4);
    assert.equal(summary.entriesWithFindings, 4);
    assert.ok(summary.findings >= 8);
  } finally {
    cleanup();
  }
});

test("writeCatalogs writes the values of the authorities and keeps the file format", async () => {
  const { root, cleanup: cleanupRoot } = makeRoot();
  const { dir, cleanup } = makeCache();
  try {
    const file = "data/models-generic.json";
    const filePath = path.join(root, file);
    // The entries have no AA_index_version field before the first write.
    fs.writeFileSync(filePath, `${JSON.stringify([
      { name: "GLM-5.3", type: "image2text", vendor: "zai-org", aa_slug: "glm-5-3", [AA_INDEX_FIELD]: 45, model_id: "zai-org/GLM-5.3", model_release_date: "2026-08-18", context_window_K: 1024, huggingface_url: "https://huggingface.co/zai-org/GLM-5.3", param_count_B: 753 },
      { name: "No AA data", type: "text2text", vendor: "acme", aa_slug: null, [AA_INDEX_FIELD]: null, model_id: "acme/unknown", model_release_date: null, context_window_K: null, huggingface_url: null, param_count_B: null },
    ], null, 2)}\n`);
    const sources = {
      modelsDev: { data: [
        { provider: "nebius", id: "zai-org/GLM-5.3", canonicalId: "zhipuai/glm-5.3", name: "GLM 5.3", releaseDate: "2026-08-14", contextTokens: 1048576, outputTokens: 131072, inputModalities: ["text"], outputModalities: ["text"], inputPrice: 1.4, outputPrice: 4.4, cacheReadPrice: 0.26, cacheWritePrice: null },
      ] },
      artificialAnalysis: { data: [aaRow()], indexVersion: "5.0.2" },
    };
    const options = { cacheDir: dir, fetchImpl: noNetwork };

    const first = await runWrite(root, sources, options);
    assert.equal(first.length, 2, "one plan for each catalog file");
    assert.equal(first[0].file, file);
    assert.equal(first[0].written, true);
    assert.equal(first[1].written, false, "the OpenAI catalog has no entry");
    assert.deepEqual(first[0].changes.map((change) => `${change.modelId} ${change.field}: ${JSON.stringify(change.from)} -> ${JSON.stringify(change.to)}`), [
      `zai-org/GLM-5.3 name: "GLM-5.3" -> "GLM 5.3"`,
      `zai-org/GLM-5.3 type: "image2text" -> "text2text"`,
      `zai-org/GLM-5.3 model_release_date: "2026-08-18" -> "2026-08-14"`,
      `zai-org/GLM-5.3 ${AA_INDEX_FIELD}: 45 -> 32`,
      `zai-org/GLM-5.3 ${AA_VERSION_FIELD}: null -> "5.0.2"`,
      `acme/unknown ${AA_VERSION_FIELD}: null -> null`,
    ]);

    const text = fs.readFileSync(filePath, "utf8");
    const updated = JSON.parse(text);
    assert.equal(text, `${JSON.stringify(updated, null, 2)}\n`, "the file keeps the catalog format");
    assert.deepEqual(Object.keys(updated[0]), [
      "name", "type", "vendor", "aa_slug", AA_INDEX_FIELD, AA_VERSION_FIELD, "model_id", "model_release_date",
      "context_window_K", "huggingface_url", "param_count_B",
    ]);
    assert.equal(updated[0].name, "GLM 5.3");
    assert.equal(updated[0].model_release_date, "2026-08-14");
    assert.equal(updated[0].context_window_K, 1024, "a value that agrees does not change");
    assert.equal(updated[0][AA_INDEX_FIELD], 32);
    assert.equal(updated[0][AA_VERSION_FIELD], "5.0.2");
    assert.equal(updated[0].param_count_B, 753);
    assert.equal(updated[1][AA_INDEX_FIELD], null);
    assert.equal(Object.hasOwn(updated[1], AA_VERSION_FIELD), true, "every entry gets the version field");

    // A second run has nothing to change and does not write the file.
    const second = await runWrite(root, sources, options);
    assert.deepEqual(second[0].changes, []);
    assert.equal(second[0].written, false);
    assert.equal(fs.readFileSync(filePath, "utf8"), text);
  } finally {
    cleanup();
    cleanupRoot();
  }
});

test("writeCatalogs puts the catalog back in the order of its dates when no value changes", async () => {
  const { root, cleanup } = makeRoot([
    { name: "GLM-5.3", type: "text2text", vendor: "zai-org", aa_slug: "glm-5-3", [AA_INDEX_FIELD]: 32, [AA_VERSION_FIELD]: "5.0.2", model_id: "zai-org/GLM-5.3", model_release_date: "2026-08-14", context_window_K: 1024, huggingface_url: null, param_count_B: 753 },
    { name: "DeepSeek V4.1 Flash", type: "image2text", vendor: "deepseek", aa_slug: "deepseek-v4-1-flash", [AA_INDEX_FIELD]: 41, [AA_VERSION_FIELD]: "5.0.2", model_id: "deepseek-ai/DeepSeek-V4.1-Flash", model_release_date: "2026-12-14", context_window_K: 1024, huggingface_url: null, param_count_B: 552 },
  ]);
  // The test has its own empty cache, so a copy of a real model page in the
  // cache of the project cannot answer for the slugs of the entries.
  const cache = makeCache();
  try {
    const sources = { modelsDev: { data: [] }, artificialAnalysis: { data: [], indexVersion: "5.0.2" }, artificialAnalysisModelList: { data: [] } };
    // Artificial Analysis has no page for the slugs of the entries.
    const notFound = async () => new Response("not found", { status: 404 });
    const written = await runWrite(root, sources, { fetchImpl: notFound, cacheDir: cache.dir });

    assert.deepEqual(written[0].changes, [], "no value changes");
    assert.equal(written[0].written, true, "the file is written because an entry moved");
    const catalog = JSON.parse(fs.readFileSync(path.join(root, "data/models-generic.json"), "utf8"));
    assert.deepEqual(catalog.map((item) => item.model_id), ["deepseek-ai/DeepSeek-V4.1-Flash", "zai-org/GLM-5.3"]);
  } finally {
    cleanup();
    cache.cleanup();
  }
});

test("writeCatalogs does not write a file that is not in the catalog format", async () => {
  const { root, cleanup } = makeRoot();
  // The test has its own empty cache, so the cache of the project cannot
  // answer for a model page.
  const cache = makeCache();
  try {
    const filePath = path.join(root, "data/models-generic.json");
    const indented = `${JSON.stringify([
      { name: "GLM-5.3", type: "text2text", vendor: "zai-org", aa_slug: "glm-5-3", [AA_INDEX_FIELD]: 45, [AA_VERSION_FIELD]: null, model_id: "zai-org/GLM-5.3", model_release_date: "2026-08-18", context_window_K: 1024, huggingface_url: null, param_count_B: 753 },
    ], null, 4)}\n`;
    fs.writeFileSync(filePath, indented);
    const sources = {
      modelsDev: { data: [] },
      artificialAnalysis: { data: [aaRow()], indexVersion: "5.0.2" },
    };

    await assert.rejects(
      () => runWrite(root, sources, { fetchImpl: noNetwork, cacheDir: cache.dir }),
      /data\/models-generic\.json is not in the catalog format/,
    );
    assert.equal(fs.readFileSync(filePath, "utf8"), indented, "the file is not changed");
  } finally {
    cleanup();
    cache.cleanup();
  }
});

test("writeCatalogs stops when the Artificial Analysis index version is unknown", async () => {
  const { root, cleanup } = makeRoot();
  // The test has its own empty cache, so the cache of the project cannot
  // answer for a model page.
  const cache = makeCache();
  try {
    const filePath = path.join(root, "data/models-generic.json");
    const original = `${JSON.stringify([
      { name: "GLM-5.3", type: "text2text", vendor: "zai-org", aa_slug: "glm-5-3", [AA_INDEX_FIELD]: 45, [AA_VERSION_FIELD]: null, model_id: "zai-org/GLM-5.3", model_release_date: "2026-08-18", context_window_K: 1024, huggingface_url: null, param_count_B: 753 },
    ], null, 2)}\n`;
    fs.writeFileSync(filePath, original);
    const sources = {
      modelsDev: { data: [] },
      artificialAnalysis: { data: [aaRow()], indexVersion: null },
    };

    await assert.rejects(
      () => runWrite(root, sources, { fetchImpl: noNetwork, cacheDir: cache.dir }),
      /index version/,
    );
    assert.equal(fs.readFileSync(filePath, "utf8"), original, "the file is not changed");
  } finally {
    cleanup();
    cache.cleanup();
  }
});

// --- Models that the catalog does not have ---------------------------------

// One row of the Artificial Analysis model list, in the shape
// parseArtificialAnalysisModelList() returns.
const listRelease = (overrides = {}) => ({
  slug: "qwen3-8-27b",
  name: "Qwen3.8 27B",
  deprecated: true,
  releaseDate: "2026-08-14",
  creatorSlug: "alibaba",
  creatorName: "Alibaba",
  modelNames: ["Qwen3.8 27B (Xhigh)"],
  ...overrides,
});

// The model page of Qwen3.8 27B: the model is deprecated, so the leaderboard
// does not list it.
const qwenPage = () => aaPage([
  rawAaRow({ id: "q1", slug: "qwen3-8-27b", name: "Qwen3.8 27B (Xhigh)", suffix: "Xhigh", deprecated: true, intelligenceIndex: 20.1068756031705, parameters: 27, contextWindowTokens: 256000, releaseDate: "2026-08-14", modelWeightsSourceUrl: "https://huggingface.co/Qwen/Qwen3.8-27B", release: { slug: "qwen3-8-27b", name: "Qwen3.8 27B" } }),
  rawAaRow({ id: "q2", slug: "qwen3-8-27b-medium", name: "Qwen3.8 27B (Medium)", suffix: "Medium", deprecated: true, intelligenceIndex: 17.5, parameters: 27, contextWindowTokens: 256000, releaseDate: "2026-08-14", release: { slug: "qwen3-8-27b", name: "Qwen3.8 27B" } }),
]);

const qwenSources = () => ({
  modelsDev: { data: [
    { provider: "nebius", id: "Qwen/Qwen3.8-27B", canonicalId: "alibaba/qwen3.8-27b", name: "Qwen3.8 27B", releaseDate: "2026-08-14", contextTokens: 256000, outputTokens: null, inputModalities: ["text", "image", "video"], outputModalities: ["text"], inputPrice: 0.5, outputPrice: 3, cacheReadPrice: 0.1, cacheWritePrice: null },
    { provider: "nebius", id: "vendor/unknown", canonicalId: null, name: "A model that is not on Artificial Analysis", releaseDate: "2026-12-01", contextTokens: 1024, outputTokens: null, inputModalities: ["text"], outputModalities: ["text"], inputPrice: null, outputPrice: null, cacheReadPrice: null, cacheWritePrice: null },
  ] },
  artificialAnalysis: { data: [aaRow()], indexVersion: "5.0.2" },
  artificialAnalysisModelList: { data: [listRelease(), listRelease({ slug: "glm-5-3", name: "GLM-5.3", deprecated: false, modelNames: [] })] },
});

// Answers the model page and the Hugging Face API. Every other URL fails.
const fakeNetwork = (requests) => async (url) => {
  requests.push(String(url));
  if (String(url) === "https://artificialanalysis.ai/models/qwen3-8-27b") return new Response(qwenPage());
  if (String(url) === "https://huggingface.co/api/models/Qwen/Qwen3.8-27B") {
    return new Response(JSON.stringify({ safetensors: { total: 27781427952 } }), { status: 200 });
  }
  return new Response("not found", { status: 404 });
};

test("crossCheck finds a model by its name in the model list and reads its model page", async () => {
  const { dir, cleanup } = makeCache();
  try {
    const catalogs = [{
      file: "data/models-generic.json",
      entries: [{ name: "Qwen3.8 27B", type: "image2text", vendor: "Qwen", aa_slug: null, [AA_INDEX_FIELD]: null, [AA_VERSION_FIELD]: null, model_id: "Qwen/Qwen3.8-27B", model_release_date: "2026-08-14", context_window_K: 250, huggingface_url: "https://huggingface.co/Qwen/Qwen3.8-27B", param_count_B: 27.8 }],
    }];
    const requests = [];
    const [result] = await crossCheck(catalogs, qwenSources(), { cacheDir: dir, fetchImpl: fakeNetwork(requests) });

    assert.deepEqual(requests, ["https://artificialanalysis.ai/models/qwen3-8-27b"]);
    assert.equal(result.artificialAnalysis.match, "name");
    assert.equal(result.artificialAnalysis.slug, "qwen3-8-27b");
    assert.equal(result.artificialAnalysis.source, "model-page");
    assert.equal(result.artificialAnalysis.summary.intelligenceIndex, 20.1068756031705);
    // The values of models.dev agree. The catalog has no index, no version,
    // and no slug for the model.
    assert.deepEqual(
      result.findings.filter((finding) => finding.status !== "match").map((finding) => `${finding.field}:${finding.status}`),
      [`${AA_INDEX_FIELD}:missing-catalog`, `${AA_VERSION_FIELD}:missing-catalog`, "aa_slug:missing-catalog"],
    );
  } finally {
    cleanup();
  }
});

test("the slug of the catalog wins over a name that matches another model on the leaderboard", async () => {
  const { dir, cleanup } = makeCache();
  try {
    // gpt-6-sol is deprecated on Artificial Analysis: the leaderboard does not
    // list it, but it lists gpt-6-sol-daybreak-blue with the same release name.
    const catalogs = [{
      file: "data/models-openai.json",
      entries: [{ name: "GPT-6 Sol", type: "image2text", vendor: "openai", aa_slug: "gpt-6-sol", [AA_INDEX_FIELD]: 44, [AA_VERSION_FIELD]: "5.0.2", model_id: "openai/gpt-6-sol", model_release_date: "2026-09-22", context_window_K: 1025.390625, huggingface_url: null, param_count_B: null }],
    }];
    const sources = {
      modelsDev: { data: [] },
      artificialAnalysis: { data: [aaRow({ slug: "gpt-6-sol-daybreak-blue", variantSlug: null, name: "GPT-6 Sol (Daybreak Blue, max)", releaseName: "GPT-6 Sol", suffix: "Daybreak Blue, max", intelligenceIndex: null })], indexVersion: "5.0.2" },
      artificialAnalysisModelList: { data: [
        listRelease({ slug: "gpt-6-sol", name: "GPT-6 Sol", modelNames: [] }),
        listRelease({ slug: "gpt-6-sol-daybreak-blue", name: "GPT-6 Sol", deprecated: false, modelNames: [] }),
      ] },
    };
    const requests = [];
    const [result] = await crossCheck(catalogs, sources, {
      cacheDir: dir,
      fetchImpl: async (url) => {
        requests.push(String(url));
        return new Response(aaPage([rawAaRow({ id: "s1", slug: "gpt-6-sol", name: "GPT-6 Sol (Max)", suffix: "Max", deprecated: true, intelligenceIndex: 44.1, parameters: null, releaseDate: "2026-09-22", release: { slug: "gpt-6-sol", name: "GPT-6 Sol" } })]));
      },
    });

    assert.deepEqual(requests, ["https://artificialanalysis.ai/models/gpt-6-sol"]);
    assert.equal(result.artificialAnalysis.slug, "gpt-6-sol");
    assert.equal(result.artificialAnalysis.source, "model-page");
    assert.equal(result.artificialAnalysis.summary.intelligenceIndex, 44.1);
    // The entry agrees with its own model on Artificial Analysis.
    assert.deepEqual(result.findings.filter((finding) => finding.source === "Artificial Analysis" && finding.status !== "match"), []);
  } finally {
    cleanup();
  }
});

test("describeCandidates shows the Artificial Analysis data of each model that the catalog does not have", async () => {
  const { dir, cleanup } = makeCache();
  try {
    const sources = qwenSources();
    // A model whose name only starts the name of a model of the list: the
    // candidate gets no Artificial Analysis data, and `nameStart` names it.
    sources.modelsDev.data.push({ provider: "nebius", id: "reflection/beam", canonicalId: null, name: "Beam 1.0 501B A23B", releaseDate: "2026-10-05", contextTokens: 1048576, outputTokens: null, inputModalities: ["text"], outputModalities: ["text"], inputPrice: null, outputPrice: null, cacheReadPrice: null, cacheWritePrice: null });
    sources.artificialAnalysisModelList.data = [...sources.artificialAnalysisModelList.data, listRelease({ slug: "reflection-beam", name: "Beam 1.0", deprecated: false, modelNames: [] })];
    const candidates = findCatalogCandidates(sources.modelsDev.data, [], "nebius");
    const described = await describeCandidates(candidates, buildArtificialAnalysisIndex(sources.artificialAnalysis.data, sources.artificialAnalysisModelList.data), { cacheDir: dir, fetchImpl: fakeNetwork([]) });

    assert.equal(described.length, 3);
    const qwen = described.find((model) => model.id === "Qwen/Qwen3.8-27B");
    const unknown = described.find((model) => model.id === "vendor/unknown");
    const beam = described.find((model) => model.id === "reflection/beam");
    assert.equal(qwen.id, "Qwen/Qwen3.8-27B");
    assert.deepEqual(qwen.artificialAnalysis, {
      slug: "qwen3-8-27b",
      name: "Qwen3.8 27B",
      match: "name",
      deprecated: true,
      intelligenceIndex: 20.1068756031705,
      releaseDate: "2026-08-14",
      parameters: 27,
      weightsUrl: "https://huggingface.co/Qwen/Qwen3.8-27B",
      variants: [
        { slug: "qwen3-8-27b", suffix: "Xhigh", intelligenceIndex: 20.1068756031705 },
        { slug: "qwen3-8-27b-medium", suffix: "Medium", intelligenceIndex: 17.5 },
      ],
    });
    // Artificial Analysis has no model with the name of the second candidate.
    assert.equal(unknown.artificialAnalysis, null);
    assert.equal(unknown.nameStart, null);
    // The third candidate matches only by the start of its name.
    assert.equal(beam.artificialAnalysis, null);
    assert.deepEqual(beam.nameStart, { slug: "reflection-beam" });
    assert.equal(qwen.nameStart, null);
  } finally {
    cleanup();
  }
});

test("the date rule does not apply to a dated id that shares the generic slug", async () => {
  const { dir, cleanup } = makeCache();
  try {
    // The dated entry has the same slug as the generic entry. Artificial
    // Analysis dates that slug 2024-11-20, and models.dev dates the dated
    // entry 2024-08-06. The dated entry keeps the date of models.dev.
    const dated = { name: "GPT-4o (2024-11-20)", type: "image2text", vendor: "openai", aa_slug: "gpt-4o", [AA_INDEX_FIELD]: null, [AA_VERSION_FIELD]: null, model_id: "openai/gpt-4o-2024-11-20", model_release_date: "2024-08-06", context_window_K: 125, huggingface_url: null, param_count_B: null };
    const catalogs = [{ file: "data/models-openai.json", entries: [dated] }];
    const sources = {
      modelsDev: { data: [
        { provider: "openai", id: "gpt-4o-2024-11-20", canonicalId: "openai/gpt-4o-2024-11-20", name: "GPT-4o (2024-11-20)", releaseDate: "2024-08-06", contextTokens: 128000, outputTokens: 16384, inputModalities: ["text", "image"], outputModalities: ["text"], inputPrice: 2.5, outputPrice: 10, cacheReadPrice: 1.25, cacheWritePrice: null },
      ] },
      artificialAnalysis: { data: [aaRow({ slug: "gpt-4o", variantSlug: null, name: "GPT-4o (Nov '24)", releaseName: "GPT-4o", releaseDate: null, intelligenceIndex: null, parameters: null, contextTokens: 128000 })], indexVersion: "5.0.2" },
      artificialAnalysisModelList: { data: [
        listRelease({ slug: "gpt-4o", name: "GPT-4o (Nov '24)", deprecated: true, releaseDate: "2024-11-20", modelNames: [] }),
        listRelease({ slug: "gpt-4o-2024-05-13", name: "GPT-4o (May '24)", deprecated: true, releaseDate: "2024-05-13", modelNames: [] }),
      ] },
    };
    const [result] = await crossCheck(catalogs, sources, { cacheDir: dir, fetchImpl: noNetwork });

    assert.equal(result.dateFollowsArtificialAnalysis, false);
    assert.deepEqual(
      planEntryUpdates(result.entry, result.modelsDevRow, result.artificialAnalysis.summary, { aaVersion: "5.0.2", dateFollowsArtificialAnalysis: result.dateFollowsArtificialAnalysis })
        .map((change) => change.field),
      [],
      "the dated entry keeps its date",
    );
  } finally {
    cleanup();
  }
});

test("addCatalogModel writes an entry from models.dev, Artificial Analysis, and Hugging Face", async () => {
  const existing = { name: "GLM-5.3", type: "text2text", vendor: "zai-org", aa_slug: "glm-5-3", [AA_INDEX_FIELD]: 32, [AA_VERSION_FIELD]: "5.0.2", model_id: "zai-org/GLM-5.3", model_release_date: "2026-08-14", context_window_K: 1024, huggingface_url: "https://huggingface.co/zai-org/GLM-5.3", param_count_B: 753 };
  const { root, cleanup } = makeRoot([existing]);
  const { dir, cleanup: cleanupCache } = makeCache();
  try {
    const requests = [];
    const added = await addCatalogModel(loadCatalogs(root), qwenSources(), "Qwen/Qwen3.8-27B", {
      root, cacheDir: dir, fetchImpl: fakeNetwork(requests), providerId: "nebius",
    });

    assert.equal(added.file, "data/models-generic.json");
    assert.equal(added.warnings.length, 0);
    assert.deepEqual(added.entry, {
      name: "Qwen3.8 27B",
      type: "image2text",
      vendor: "Qwen",
      aa_slug: "qwen3-8-27b",
      [AA_INDEX_FIELD]: 20,
      [AA_VERSION_FIELD]: "5.0.2",
      model_id: "Qwen/Qwen3.8-27B",
      model_release_date: "2026-08-14",
      context_window_K: 250,
      huggingface_url: "https://huggingface.co/Qwen/Qwen3.8-27B",
      param_count_B: 27.8,
    });
    assert.deepEqual(requests, [
      "https://artificialanalysis.ai/models/qwen3-8-27b",
      "https://huggingface.co/api/models/Qwen/Qwen3.8-27B",
    ]);

    // The model has the same date as the entry that is in the catalog. It
    // goes after that entry, and the file keeps the catalog format.
    const text = fs.readFileSync(path.join(root, "data/models-generic.json"), "utf8");
    const catalog = JSON.parse(text);
    assert.equal(catalog.length, 2);
    assert.equal(catalog[0].model_id, "zai-org/GLM-5.3");
    assert.equal(catalog[1].model_id, "Qwen/Qwen3.8-27B");
    assert.equal(text, `${JSON.stringify(catalog, null, 2)}\n`);

    // The model is in the catalog now: a second add stops with an error.
    await assert.rejects(
      () => addCatalogModel(loadCatalogs(root), qwenSources(), "Qwen/Qwen3.8-27B", { root, cacheDir: dir, fetchImpl: fakeNetwork([]), providerId: "nebius" }),
      /Qwen\/Qwen3\.8-27B is in data\/models-generic\.json/,
    );
  } finally {
    cleanupCache();
    cleanup();
  }
});

test("crossCheck compares the catalog date with the model list date of a leaderboard model", async () => {
  const { dir, cleanup } = makeCache();
  try {
    // A leaderboard row has no release date. The model list has the date of
    // every model, so the date is compared from there.
    const catalogs = [{
      file: "data/models-generic.json",
      entries: [{ name: "DeepSeek V4.1 Flash", type: "image2text", vendor: "deepseek", aa_slug: "deepseek-v4-1-flash", [AA_INDEX_FIELD]: 41, [AA_VERSION_FIELD]: "5.0.2", model_id: "deepseek-ai/DeepSeek-V4.1-Flash", model_release_date: "2026-09-10", context_window_K: 1024, huggingface_url: null, param_count_B: 552 }],
    }];
    const sources = {
      modelsDev: { data: [] },
      artificialAnalysis: { data: [aaRow({ slug: "deepseek-v4-1-flash", variantSlug: null, name: "DeepSeek V4.1 Flash 1214 (Max)", releaseName: "DeepSeek V4.1 Flash 1214", releaseDate: null, intelligenceIndex: 40.64, parameters: 552, contextTokens: 1048576 })], indexVersion: "5.0.2" },
      artificialAnalysisModelList: { data: [listRelease({ slug: "deepseek-v4-1-flash", name: "DeepSeek V4.1 Flash 1214", deprecated: false, releaseDate: "2026-12-14", modelNames: [] })] },
    };
    const [result] = await crossCheck(catalogs, sources, { cacheDir: dir, fetchImpl: noNetwork });
    assert.deepEqual(
      result.findings.filter((finding) => finding.status !== "match").map((finding) => `${finding.field}:${finding.status}`),
      ["model:not-found", "model_release_date:differ"],
    );
    assert.equal(result.artificialAnalysis.summary.releaseDate, "2026-12-14");
  } finally {
    cleanup();
  }
});

test("addCatalogModel writes no slug and no index for a match by the start of the name", async () => {
  const { root, cleanup } = makeRoot([]);
  const { dir, cleanup: cleanupCache } = makeCache();
  try {
    const sources = qwenSources();
    sources.modelsDev.data[0].id = "reflection/beam";
    sources.modelsDev.data[0].name = "Beam 1.0 501B A23B";
    sources.artificialAnalysisModelList.data = [listRelease({ slug: "reflection-beam", name: "Beam 1.0", deprecated: false, modelNames: [] })];
    const requests = [];
    const fetchImpl = async (url) => {
      requests.push(String(url));
      return new Response("not found", { status: 404 });
    };
    const added = await addCatalogModel(loadCatalogs(root), sources, "reflection/beam", { root, cacheDir: dir, fetchImpl, providerId: "nebius" });

    // A "Healthcare" or "fast" variant can be a different model: no source says
    // that it is the base model.
    assert.equal(added.entry.aa_slug, null);
    assert.equal(added.entry[AA_INDEX_FIELD], null);
    assert.equal(added.entry[AA_VERSION_FIELD], null);
    assert.equal(added.entry.huggingface_url, null);
    assert.equal(added.entry.param_count_B, null);
    assert.deepEqual(requests, [], "no model page and no Hugging Face request");
    assert.equal(added.warnings.length, 1);
    assert.match(added.warnings[0], /Artificial Analysis has no model with the exact name "Beam 1\.0 501B A23B"/);
    assert.match(added.warnings[0], /The closest model is "reflection-beam", found by the start of the name/);
  } finally {
    cleanupCache();
    cleanup();
  }
});

test("addCatalogModel stops when models.dev has no row for the model, and warns when Artificial Analysis has no model", async () => {
  const { root, cleanup } = makeRoot();
  const { dir, cleanup: cleanupCache } = makeCache();
  try {
    const options = { root, cacheDir: dir, providerId: "nebius", fetchImpl: fakeNetwork([]) };
    await assert.rejects(
      () => addCatalogModel(loadCatalogs(root), qwenSources(), "Qwen/Qwen3.8-27B", { ...options, providerId: "openai" }),
      /models\.dev has no row for Qwen\/Qwen3\.8-27B at openai/,
    );

    // Artificial Analysis has no model with the name of this row. The entry
    // is added without a slug and without an index.
    const added = await addCatalogModel(loadCatalogs(root), qwenSources(), "vendor/unknown", options);
    assert.equal(added.entry.aa_slug, null);
    assert.equal(added.entry[AA_INDEX_FIELD], null);
    assert.equal(added.entry[AA_VERSION_FIELD], null);
    assert.equal(added.entry.model_id, "vendor/unknown");
    assert.equal(added.warnings.length, 1);
    assert.match(added.warnings[0], /Artificial Analysis has no model with the name "A model that is not on Artificial Analysis"/);
  } finally {
    cleanupCache();
    cleanup();
  }
});

test("addCatalogModel writes the prices for the OpenAI catalog", async () => {
  const { root, cleanup } = makeRoot();
  const { dir, cleanup: cleanupCache } = makeCache();
  try {
    const sources = {
      modelsDev: { data: [
        { provider: "openai", id: "gpt-6.3-astra", canonicalId: "openai/gpt-6.3-astra", name: "GPT-6.3 Astra", releaseDate: "2026-12-11", contextTokens: 1050000, outputTokens: 128000, inputModalities: ["text", "image", "pdf", "audio"], outputModalities: ["text"], inputPrice: 8, outputPrice: 40, cacheReadPrice: 0.4, cacheWritePrice: 10 },
      ] },
      artificialAnalysis: { data: [aaRow({ slug: "gpt-6-3-astra", variantSlug: null, name: "GPT-6.3 Astra (Max)", releaseName: "GPT-6.3 Astra", suffix: "Max", intelligenceIndex: 64.03, parameters: null, contextTokens: 1050000, releaseDate: null, isOpenWeights: false })], indexVersion: "5.0.2" },
      artificialAnalysisModelList: { data: [listRelease({ slug: "gpt-6-3-astra", name: "GPT-6.3 Astra", deprecated: false, releaseDate: "2026-12-11", modelNames: [] })] },
    };
    const requests = [];
    const added = await addCatalogModel(loadCatalogs(root), sources, "gpt-6.3-astra", {
      root, cacheDir: dir, providerId: "openai",
      fetchImpl: async (url) => {
        requests.push(String(url));
        return new Response(aaPage([rawAaRow({ id: "g1", slug: "gpt-6-3-astra", name: "GPT-6.3 Astra (Max)", suffix: "Max", releaseName: "GPT-6.3 Astra", intelligenceIndex: 64.03, parameters: null, contextWindowTokens: 1050000, releaseDate: null, isOpenWeights: false, release: { slug: "gpt-6-3-astra", name: "GPT-6.3 Astra" } })]));
      },
    });

    assert.equal(added.file, "data/models-openai.json");
    assert.equal(added.entry.model_id, "openai/gpt-6.3-astra");
    assert.equal(added.entry.type, "image2text");
    assert.equal(added.entry.aa_slug, "gpt-6-3-astra");
    assert.equal(added.entry[AA_INDEX_FIELD], 64);
    assert.deepEqual([
      added.entry.input_price_per_million_tokens, added.entry.cached_input_price_per_million_tokens,
      added.entry.cache_write_price_per_million_tokens, added.entry.output_price_per_million_tokens,
    ], [8, 0.4, 10, 40]);
    // --add reads the model page, because only the page has the Hugging Face
    // link. A closed-weights model gives no warning about Hugging Face.
    assert.deepEqual(requests, ["https://artificialanalysis.ai/models/gpt-6-3-astra"]);
    assert.deepEqual(added.warnings, []);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, "data/models-openai.json"), "utf8")).length, 1);
  } finally {
    cleanupCache();
    cleanup();
  }
});

test("crossCheck lets the date of a generic entry follow Artificial Analysis when a newer snapshot exists", async () => {
  const { dir, cleanup } = makeCache();
  try {
    const catalogs = [{
      file: "data/models-generic.json",
      entries: [
        // A generic name. Artificial Analysis has dated snapshots, and the
        // generic slug is the newest snapshot.
        { name: "DeepSeek V4.1 Flash", type: "image2text", vendor: "deepseek", aa_slug: "deepseek-v4-1-flash", [AA_INDEX_FIELD]: 41, [AA_VERSION_FIELD]: "5.0.2", model_id: "deepseek-ai/DeepSeek-V4.1-Flash", model_release_date: "2026-09-10", context_window_K: 1024, huggingface_url: null, param_count_B: 552 },
        // A later date on Artificial Analysis, but no dated snapshot: models.dev
        // stays the authority for the date.
        { name: "GLM-5.4", type: "text2text", vendor: "zai-org", aa_slug: "glm-5-4", [AA_INDEX_FIELD]: 42, [AA_VERSION_FIELD]: "5.0.2", model_id: "zai-org/GLM-5.4", model_release_date: "2026-11-23", context_window_K: 1024, huggingface_url: null, param_count_B: null },
      ],
    }];
    const sources = {
      modelsDev: { data: [
        { provider: "nebius", id: "deepseek-ai/DeepSeek-V4.1-Flash", canonicalId: null, name: "DeepSeek V4.1 Flash", releaseDate: "2026-09-10", contextTokens: 1048576, outputTokens: null, inputModalities: ["text", "image"], outputModalities: ["text"], inputPrice: null, outputPrice: null, cacheReadPrice: null, cacheWritePrice: null },
        { provider: "nebius", id: "zai-org/GLM-5.4", canonicalId: null, name: "GLM-5.4", releaseDate: "2026-11-23", contextTokens: 1048576, outputTokens: null, inputModalities: ["text"], outputModalities: ["text"], inputPrice: null, outputPrice: null, cacheReadPrice: null, cacheWritePrice: null },
      ] },
      artificialAnalysis: { data: [
        aaRow({ slug: "deepseek-v4-1-flash", variantSlug: null, name: "DeepSeek V4.1 Flash 1214 (Max)", releaseName: "DeepSeek V4.1 Flash 1214", releaseDate: null, intelligenceIndex: 40.64, parameters: 552, contextTokens: 1048576 }),
        aaRow({ slug: "glm-5-4", variantSlug: null, name: "GLM-5.4 (Max)", releaseName: "GLM-5.4", releaseDate: null, intelligenceIndex: 41.68, parameters: null, contextTokens: 1048576 }),
      ], indexVersion: "5.0.2" },
      artificialAnalysisModelList: { data: [
        listRelease({ slug: "deepseek-v4-1-flash", name: "DeepSeek V4.1 Flash 1214", deprecated: false, releaseDate: "2026-12-14", modelNames: [] }),
        listRelease({ slug: "deepseek-v4-1-flash-0910", name: "DeepSeek V4.1 Flash", deprecated: true, releaseDate: "2026-09-10", modelNames: [] }),
        listRelease({ slug: "glm-5-4", name: "GLM-5.4", deprecated: false, releaseDate: "2026-12-02", modelNames: [] }),
      ] },
    };
    const catalogsLoaded = { file: catalogs[0].file, text: "", entries: catalogs[0].entries };
    const results = await crossCheck([catalogsLoaded], sources, { cacheDir: dir, fetchImpl: noNetwork });
    const [deepseek, glm] = results;
    assert.equal(deepseek.dateFollowsArtificialAnalysis, true);
    assert.deepEqual(
      planEntryUpdates(deepseek.entry, deepseek.modelsDevRow, deepseek.artificialAnalysis.summary, { aaVersion: "5.0.2", dateFollowsArtificialAnalysis: deepseek.dateFollowsArtificialAnalysis })
        .map((change) => `${change.field}: ${change.from} -> ${change.to}`),
      ["model_release_date: 2026-09-10 -> 2026-12-14"],
    );
    assert.equal(glm.dateFollowsArtificialAnalysis, false);

    // After the write, the date in the catalog is the Artificial Analysis
    // date. The rule still applies, and --write does not change the date back.
    const written = { ...deepseek.entry, model_release_date: "2026-12-14" };
    const [afterWrite] = await crossCheck([{ file: catalogs[0].file, text: "", entries: [written] }], sources, { cacheDir: dir, fetchImpl: noNetwork });
    assert.equal(afterWrite.dateFollowsArtificialAnalysis, true);
    assert.deepEqual(
      planEntryUpdates(afterWrite.entry, afterWrite.modelsDevRow, afterWrite.artificialAnalysis.summary, { aaVersion: "5.0.2", dateFollowsArtificialAnalysis: true }),
      [],
    );
  } finally {
    cleanup();
  }
});

test("addCatalogModel keeps the URL and the parameter count empty when Hugging Face has no public data", async () => {
  const { root, cleanup } = makeRoot([]);
  const { dir, cleanup: cleanupCache } = makeCache();
  try {
    // The model page names a Hugging Face repository that answers 401.
    const sources = qwenSources();
    sources.modelsDev.data[0].id = "zai-org/GLM-5.4";
    sources.modelsDev.data[0].name = "GLM-5.4";
    sources.artificialAnalysisModelList.data = [listRelease({ slug: "glm-5-4", name: "GLM-5.4", modelNames: [] })];
    const fetchImpl = async (url) => {
      if (String(url) === "https://artificialanalysis.ai/models/glm-5-4") return new Response(qwenPage());
      return new Response(JSON.stringify({ error: "Invalid username or password." }), { status: 401 });
    };
    const added = await addCatalogModel(loadCatalogs(root), sources, "zai-org/GLM-5.4", { root, cacheDir: dir, fetchImpl, providerId: "nebius" });

    assert.equal(added.entry.huggingface_url, null);
    assert.equal(added.entry.param_count_B, 27, "the parameter count of Artificial Analysis is the fallback");
    assert.equal(added.warnings.length, 1);
    assert.match(added.warnings[0], /Hugging Face does not give public data for https:\/\/huggingface\.co\/Qwen\/Qwen3\.8-27B \(401\)/);
  } finally {
    cleanupCache();
    cleanup();
  }
});

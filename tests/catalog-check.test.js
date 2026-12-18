const assert = require("node:assert/strict");
const test = require("node:test");

const {
  AA_INDEX_FIELD,
  AA_VERSION_FIELD,
  applyUpdates,
  baseName,
  buildArtificialAnalysisIndex,
  buildCatalogEntry,
  buildModelsDevIndex,
  catalogTypeFromModalities,
  compareEntry,
  findArtificialAnalysisRelease,
  findCatalogCandidates,
  findCandidateRelease,
  findModelsDevMatches,
  findUnlistedEntries,
  formatTokensK,
  hasDateSuffix,
  hasDatedSnapshots,
  insertCatalogEntry,
  loadHuggingFaceModel,
  normalizeId,
  orderCatalogEntries,
  planEntryUpdates,
  pickModelsDevRow,
} = require("../tools/catalog-check.js");
const { summarizeArtificialAnalysis } = require("../tools/catalog-sources.js");

const AA_VERSION = "5.0.2";

// One models.dev row in the shape parseModelsDev() returns.
const devRow = (overrides = {}) => ({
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
  ...overrides,
});

// One Artificial Analysis row in the shape parseArtificialAnalysis() returns.
const aaRow = (overrides = {}) => ({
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
  ...overrides,
});

const entry = (overrides = {}) => ({
  name: "GLM-5.3",
  type: "text2text",
  vendor: "zai-org",
  aa_slug: "glm-5-3",
  [AA_INDEX_FIELD]: 32,
  [AA_VERSION_FIELD]: AA_VERSION,
  model_id: "zai-org/GLM-5.3",
  model_release_date: "2026-08-14",
  context_window_K: 1024,
  huggingface_url: "https://huggingface.co/zai-org/GLM-5.3",
  param_count_B: 753,
  ...overrides,
});

const summary = (row = aaRow()) => summarizeArtificialAnalysis([row]);
const finding = (findings, field, source) => findings.find((item) => item.field === field && item.source === source);
const planned = (changes, field) => changes.find((change) => change.field === field);

// --- Ids ------------------------------------------------------------------

test("normalizeId and baseName follow the model loader's id rule", () => {
  assert.equal(normalizeId("zai-org/GLM-5.3"), "zai-org-glm-5-3");
  assert.equal(normalizeId("GPT-5.5"), "gpt-5-5");
  assert.equal(normalizeId(" openai/gpt-oss-120b "), "openai-gpt-oss-120b");
  assert.equal(baseName("meta-llama/Llama-3.3-70B-Instruct"), "llama-3-3-70b-instruct");
  assert.equal(baseName("gpt-5.4"), "gpt-5-4");
});

// --- models.dev matching --------------------------------------------------

test("models.dev rows match the catalog by id, by canonical id, and by base name", () => {
  const index = buildModelsDevIndex([
    devRow(),
    devRow({ provider: "openai", id: "gpt-5.4", canonicalId: "openai/gpt-5.4", name: "GPT-5.4" }),
    devRow({ provider: "poe", id: "gpt-5.4-chat", canonicalId: "openai/gpt-5.4", name: "GPT-5.4 on Poe" }),
    devRow({ provider: "deepinfra", id: "deepseek-ai/DeepSeek-V4-Pro-0813", canonicalId: null }),
  ]);

  assert.deepEqual(findModelsDevMatches(entry(), index).map((row) => row.provider), ["nebius"]);
  // The full id matches one row and the canonical id matches a second row.
  assert.deepEqual(
    findModelsDevMatches(entry({ model_id: "openai/gpt-5.4" }), index).map((row) => row.provider),
    ["openai", "poe"],
  );
  // A provider id without the organization matches on the base name.
  assert.deepEqual(
    findModelsDevMatches(entry({ model_id: "DeepSeek-V4-Pro-0813" }), index).map((row) => row.provider),
    ["deepinfra"],
  );
  assert.deepEqual(findModelsDevMatches(entry({ model_id: "IFM/K2-Horizon-375B-A23B" }), index), []);
});

test("pickModelsDevRow uses a row of the catalog providers only, and the exact id first", () => {
  const rows = [
    devRow({ provider: "deepinfra", contextTokens: 262000 }),
    devRow({ provider: "huggingface", contextTokens: 1048576 }),
    devRow({ provider: "nebius", contextTokens: 1024000 }),
  ];
  assert.equal(pickModelsDevRow(rows, ["nebius", "huggingface"]).provider, "nebius");
  assert.equal(pickModelsDevRow(rows, ["openai", "huggingface"]).provider, "huggingface");
  // A row of another provider is not an authority. The entry keeps its values.
  assert.equal(pickModelsDevRow(rows, ["openai"]), null);
  assert.equal(pickModelsDevRow([], ["nebius"]), null);

  // Two rows of the preferred provider: the row with the catalog id itself
  // wins over a row that only shares the canonical id.
  const sameProvider = [
    devRow({ provider: "openai", id: "gpt-daybreak-blue-latest", canonicalId: "openai/gpt-5.6-sol", contextTokens: 400000 }),
    devRow({ provider: "openai", id: "gpt-5.6-sol", canonicalId: "openai/gpt-5.6-sol", contextTokens: 1050000 }),
  ];
  assert.equal(pickModelsDevRow(sameProvider, ["openai"], "openai/gpt-5.6-sol").id, "gpt-5.6-sol");
});

// --- Artificial Analysis matching -----------------------------------------

test("an Artificial Analysis release is found by slug, or by an exact name", () => {
  const index = buildArtificialAnalysisIndex([
    aaRow(),
    aaRow({ variantSlug: "glm-5-3-low", name: "GLM-5.3 (Low)", suffix: "Low", intelligenceIndex: 23.1 }),
    aaRow({ slug: "minimax-m3", variantSlug: "minimax-m3", name: "MiniMax-M3", suffix: null, releaseName: "MiniMax-M3", intelligenceIndex: 19 }),
  ]);

  const bySlug = findArtificialAnalysisRelease(entry({ aa_slug: "GLM_5.3" }), index);
  assert.equal(bySlug.match, "slug");
  assert.equal(bySlug.slug, "GLM_5.3");
  assert.equal(bySlug.rows.length, 2, "a slug keeps every variant row");

  const byName = findArtificialAnalysisRelease(entry({ aa_slug: "glm-5-3-old-name", name: "MiniMax-M3" }), index);
  assert.equal(byName.match, "name");
  assert.equal(byName.slug, "minimax-m3");

  const missing = findArtificialAnalysisRelease(entry({ aa_slug: "glm-5-3-old-name", name: "Unknown Model" }), index);
  assert.deepEqual(missing, { match: null, slug: "glm-5-3-old-name", rows: [], source: null });
});

// The model list names every model of Artificial Analysis. The leaderboard
// lists only the models that are not deprecated.
const modelList = [
  { slug: "glm-5-3", name: "GLM-5.3", deprecated: false, releaseDate: "2026-08-18", creatorSlug: "zai", creatorName: "Z.ai", modelNames: ["GLM-5.3 (Max)"] },
  { slug: "glm-5-3-flash", name: "GLM-5.3-Flash", deprecated: false, releaseDate: "2026-08-26", creatorSlug: "zai", creatorName: "Z.ai", modelNames: [] },
  { slug: "kimi-k3-1-pro", name: "Kimi K3.1 Pro", deprecated: false, releaseDate: "2026-10-23", creatorSlug: "moonshotai", creatorName: "Moonshot AI", modelNames: [] },
  { slug: "qwen3-8-27b", name: "Qwen3.8 27B", deprecated: true, releaseDate: "2026-08-14", creatorSlug: "alibaba", creatorName: "Alibaba", modelNames: ["Qwen3.8 27B (Xhigh)"] },
  { slug: "nemotron-3-5-super", name: "Nemotron 3.5 Super", deprecated: false, releaseDate: "2026-10-15", creatorSlug: "nvidia", creatorName: "NVIDIA", modelNames: [] },
  { slug: "nemotron-3-5-super-vl", name: "Nemotron 3.5 Super VL", deprecated: false, releaseDate: "2026-10-15", creatorSlug: "nvidia", creatorName: "NVIDIA", modelNames: [] },
  { slug: "twin-a", name: "Twin Model", deprecated: false, releaseDate: "2026-11-01", creatorSlug: "vendor", creatorName: "Vendor", modelNames: [] },
  { slug: "twin-b", name: "Twin Model", deprecated: false, releaseDate: "2026-11-02", creatorSlug: "vendor", creatorName: "Vendor", modelNames: [] },
  { slug: "reflection-beam", name: "Beam 1.0", deprecated: false, releaseDate: "2026-10-16", creatorSlug: "reflection", creatorName: "Reflection", modelNames: [] },
];
const listIndex = () => buildArtificialAnalysisIndex([aaRow()], modelList);

test("a model that the leaderboard does not list is found by name in the model list", () => {
  const found = findArtificialAnalysisRelease(entry({ aa_slug: null, name: "Qwen3.8 27B" }), listIndex());
  assert.deepEqual(found, { match: "name", slug: "qwen3-8-27b", rows: [], source: "model-list" });

  // The leaderboard wins when it has the model.
  const onLeaderboard = findArtificialAnalysisRelease(entry({ aa_slug: null, name: "GLM-5.3" }), listIndex());
  assert.equal(onLeaderboard.source, "leaderboard");
  assert.equal(onLeaderboard.rows.length, 1);
  // Two models of the model list have the same name: no match.
  const ambiguous = findArtificialAnalysisRelease(entry({ aa_slug: null, name: "Twin Model" }), listIndex());
  assert.equal(ambiguous.match, null);
  // Without the model list, the name is compared with the leaderboard only.
  const withoutList = findArtificialAnalysisRelease(entry({ aa_slug: null, name: "Qwen3.8 27B" }), buildArtificialAnalysisIndex([aaRow()]));
  assert.equal(withoutList.match, null);
});

test("a name that two models share is not a match, also when the leaderboard lists only one of them", () => {
  // The leaderboard row of "GPT-6 Sol (Daybreak Blue, max)" has the release
  // name "GPT-6 Sol". The deprecated model gpt-6-sol has the same name.
  const index = buildArtificialAnalysisIndex(
    [aaRow({ slug: "gpt-6-sol-daybreak-blue", variantSlug: null, name: "GPT-6 Sol (Daybreak Blue, max)", releaseName: "GPT-6 Sol", suffix: "Daybreak Blue, max", intelligenceIndex: null })],
    [
      { slug: "gpt-6-sol", name: "GPT-6 Sol", deprecated: true, releaseDate: "2026-09-22", creatorSlug: "openai", creatorName: "OpenAI", modelNames: [] },
      { slug: "gpt-6-sol-daybreak-blue", name: "GPT-6 Sol", deprecated: false, releaseDate: "2026-08-07", creatorSlug: "openai", creatorName: "OpenAI", modelNames: [] },
    ],
  );
  assert.equal(findArtificialAnalysisRelease(entry({ aa_slug: null, name: "GPT-6 Sol" }), index).match, null);
  // Without the model list, the leaderboard makes the name look unique.
  const leaderboardOnly = buildArtificialAnalysisIndex([aaRow({ slug: "gpt-6-sol-daybreak-blue", variantSlug: null, name: "GPT-6 Sol (Daybreak Blue, max)", releaseName: "GPT-6 Sol", intelligenceIndex: null })]);
  assert.equal(findArtificialAnalysisRelease(entry({ aa_slug: null, name: "GPT-6 Sol" }), leaderboardOnly).match, "name");
});

test("findCandidateRelease finds the Artificial Analysis model of a models.dev row", () => {
  const index = listIndex();
  // The exact name of the model list.
  assert.deepEqual(findCandidateRelease(devRow({ id: "Qwen/Qwen3.8-27B", name: "Qwen3.8 27B" }), index), { slug: "qwen3-8-27b", match: "name" });
  // The base name of the id is the slug.
  assert.deepEqual(findCandidateRelease(devRow({ id: "moonshotai/Kimi-K3.1-Pro", name: "Kimi K3.1 Pro (preview)" }), index), { slug: "kimi-k3-1-pro", match: "slug" });
  // The base name of the id is the slug, also when the name is different.
  assert.deepEqual(
    findCandidateRelease(devRow({ id: "nvidia/Nemotron-3.5-Super-VL", name: "Nemotron 3.5 Super VL 120B A12B" }), index),
    { slug: "nemotron-3-5-super-vl", match: "slug" },
  );
  // The name of the model list is the start of the longer name of the row.
  assert.deepEqual(
    findCandidateRelease(devRow({ id: "reflection/beam", name: "Beam 1.0 501B A23B" }), index),
    { slug: "reflection-beam", match: "name-prefix" },
  );
  // Two models share the longest name, and the id is not a slug: no match.
  assert.equal(findCandidateRelease(devRow({ id: "vendor/other", name: "Twin Model 7B" }), index), null);
  assert.equal(findCandidateRelease(devRow({ id: "vendor/unknown", name: "A model that is not there" }), index), null);
});

test("buildCatalogEntry builds an entry with the field order of the catalog", () => {
  const entry = buildCatalogEntry({
    modelsDevRow: devRow({
      id: "Qwen/Qwen3.8-27B", canonicalId: "alibaba/qwen3.8-27b", name: "Qwen3.8 27B", releaseDate: "2026-08-14",
      contextTokens: 256000, inputModalities: ["text", "image", "video"], outputModalities: ["text"],
    }),
    releaseSlug: "qwen3-8-27b",
    aaSummary: summarizeArtificialAnalysis([
      aaRow({ slug: "qwen3-8-27b", variantSlug: "qwen3-8-27b", releaseName: "Qwen3.8 27B", releaseDate: "2026-08-14", intelligenceIndex: 20.1068756031705, parameters: 27, contextTokens: 256000 }),
      aaRow({ slug: "qwen3-8-27b", variantSlug: "qwen3-8-27b-medium", releaseName: "Qwen3.8 27B", releaseDate: "2026-08-14", intelligenceIndex: 17.5, parameters: 27, contextTokens: 256000 }),
    ]),
    aaVersion: AA_VERSION,
    huggingface: { url: "https://huggingface.co/Qwen/Qwen3.8-27B", paramCountB: 27.8, createdAt: "2026-08-05", status: "ok", note: null },
  });
  assert.deepEqual(entry, {
    name: "Qwen3.8 27B",
    type: "image2text",
    vendor: "Qwen",
    aa_slug: "qwen3-8-27b",
    [AA_INDEX_FIELD]: 20,
    [AA_VERSION_FIELD]: AA_VERSION,
    model_id: "Qwen/Qwen3.8-27B",
    model_release_date: "2026-08-14",
    context_window_K: 250,
    huggingface_url: "https://huggingface.co/Qwen/Qwen3.8-27B",
    param_count_B: 27.8,
  });

  // Without public Hugging Face data, the parameter count comes from
  // Artificial Analysis and the URL stays empty.
  const closed = buildCatalogEntry({
    modelsDevRow: devRow({ id: "zai-org/GLM-5.4", name: "GLM-5.4", releaseDate: "2026-11-23", contextTokens: 1048576 }),
    releaseSlug: "glm-5-4",
    aaSummary: summarizeArtificialAnalysis([aaRow({ slug: "glm-5-4", variantSlug: "glm-5-4", releaseName: "GLM-5.4", intelligenceIndex: 41.68, parameters: null, weightsUrl: null })]),
    aaVersion: AA_VERSION,
    huggingface: null,
  });
  assert.equal(closed[AA_INDEX_FIELD], 42);
  assert.equal(closed.huggingface_url, null);
  assert.equal(closed.param_count_B, null);
});

test("buildCatalogEntry writes prices for the OpenAI catalog and uses the canonical id", () => {
  // models.dev lists an OpenAI model without the organization. The catalog
  // writes the id with the organization of the canonical id.
  const entry = buildCatalogEntry({
    modelsDevRow: devRow({
      provider: "openai", id: "gpt-6.3-astra", canonicalId: "openai/gpt-6.3-astra", name: "GPT-6.3 Astra",
      releaseDate: "2026-12-11", contextTokens: 1050000, inputModalities: ["text", "image", "pdf", "audio"],
      inputPrice: 8, outputPrice: 40, cacheReadPrice: 0.4, cacheWritePrice: 10,
    }),
    releaseSlug: "gpt-6-3-astra",
    aaSummary: summarizeArtificialAnalysis([aaRow({ slug: "gpt-6-3-astra", variantSlug: null, releaseName: "GPT-6.3 Astra", intelligenceIndex: 64.03, parameters: null, weightsUrl: null })]),
    aaVersion: AA_VERSION,
    huggingface: null,
    prices: true,
  });
  assert.deepEqual(Object.keys(entry), [
    "name", "type", "vendor", "aa_slug", AA_INDEX_FIELD, AA_VERSION_FIELD, "model_id", "model_release_date",
    "context_window_K", "huggingface_url", "param_count_B",
    "input_price_per_million_tokens", "cached_input_price_per_million_tokens", "cache_write_price_per_million_tokens", "output_price_per_million_tokens",
  ]);
  assert.equal(entry.model_id, "openai/gpt-6.3-astra");
  assert.equal(entry.vendor, "openai");
  assert.equal(entry.context_window_K, 1025.390625);
  assert.deepEqual([
    entry.input_price_per_million_tokens, entry.cached_input_price_per_million_tokens,
    entry.cache_write_price_per_million_tokens, entry.output_price_per_million_tokens,
  ], [8, 0.4, 10, 40]);
  // Without Artificial Analysis data, the entry has no slug and no index.
  const noIndex = buildCatalogEntry({ modelsDevRow: devRow(), releaseSlug: null, aaSummary: null, aaVersion: AA_VERSION, huggingface: null });
  assert.equal(noIndex.aa_slug, null);
  assert.equal(noIndex[AA_INDEX_FIELD], null);
  assert.equal(noIndex[AA_VERSION_FIELD], null);

  // The id of the provider keeps its name. The canonical id only gives the
  // organization: Daybreak Red is GPT-5.6 Cyber, but the provider lists it as
  // gpt-daybreak-red-latest.
  const alias = buildCatalogEntry({
    modelsDevRow: devRow({ provider: "openai", id: "gpt-daybreak-red-latest", canonicalId: "openai/gpt-5.6-cyber", name: "Daybreak Red", releaseDate: "2026-08-07", contextTokens: 400000 }),
    releaseSlug: null,
    aaSummary: null,
    aaVersion: AA_VERSION,
    huggingface: null,
    prices: true,
  });
  assert.equal(alias.model_id, "openai/gpt-daybreak-red-latest");
  assert.equal(alias.vendor, "openai");
});

test("orderCatalogEntries keeps the catalog in the order of the release dates, newest first", () => {
  const catalog = [
    entry({ model_id: "vendor/sept", model_release_date: "2026-09-10" }),
    entry({ model_id: "vendor/dec", model_release_date: "2026-12-14" }),
    entry({ model_id: "vendor/sept-2", model_release_date: "2026-09-10" }),
    entry({ model_id: "vendor/undated", model_release_date: null }),
  ];
  // Entries with the same date keep their order. A model without a date goes
  // to the end.
  assert.deepEqual(
    orderCatalogEntries(catalog).map((item) => item.model_id),
    ["vendor/dec", "vendor/sept", "vendor/sept-2", "vendor/undated"],
  );
  assert.equal(catalog[0].model_id, "vendor/sept", "the input array is not changed");
});

test("insertCatalogEntry keeps the catalog in the order of the release dates, newest first", () => {
  const catalog = [
    entry({ model_id: "vendor/new", model_release_date: "2026-10-01" }),
    entry({ model_id: "vendor/middle", model_release_date: "2026-08-14" }),
    entry({ model_id: "vendor/middle-2", model_release_date: "2026-08-14" }),
    entry({ model_id: "vendor/old", model_release_date: "2025-01-01" }),
  ];
  const added = entry({ model_id: "vendor/added", model_release_date: "2026-09-01" });
  assert.deepEqual(insertCatalogEntry(catalog, added).map((item) => item.model_id), ["vendor/new", "vendor/added", "vendor/middle", "vendor/middle-2", "vendor/old"]);
  // A model with the same date as an entry goes after that entry. A model
  // without a date goes to the end.
  const sameDay = entry({ model_id: "vendor/same-day", model_release_date: "2026-08-14" });
  assert.equal(insertCatalogEntry(catalog, sameDay).indexOf(sameDay), 3);
  const undated = entry({ model_id: "vendor/undated", model_release_date: null });
  assert.equal(insertCatalogEntry(catalog, undated).at(-1), undated);
  // The function does not change the input array.
  assert.equal(catalog.length, 4);
});

test("loadHuggingFaceModel reads the public model data of Hugging Face", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (String(url).endsWith("Qwen/Qwen3.8-27B")) {
      return new Response(JSON.stringify({ id: "Qwen/Qwen3.8-27B", createdAt: "2026-08-05T08:22:59.000Z", safetensors: { total: 27781427952, parameters: { BF16: 27781427952 } } }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: "Invalid username or password." }), { status: 401 });
  };
  const open = await loadHuggingFaceModel("https://huggingface.co/Qwen/Qwen3.8-27B", { fetchImpl });
  assert.deepEqual(calls, ["https://huggingface.co/api/models/Qwen/Qwen3.8-27B"]);
  assert.deepEqual(open, { url: "https://huggingface.co/Qwen/Qwen3.8-27B", paramCountB: 27.8, createdAt: "2026-08-05", status: "ok", note: null });

  // Three significant digits, as the catalog writes a parameter count.
  const large = await loadHuggingFaceModel("https://huggingface.co/moonshotai/Kimi-K3.1-Pro", {
    fetchImpl: async () => new Response(JSON.stringify({ safetensors: { total: 2780110363392 } }), { status: 200 }),
  });
  assert.equal(large.paramCountB, 2780);

  // A repository that is not public, or a network failure, gives no data.
  const gated = await loadHuggingFaceModel("https://huggingface.co/zai-org/GLM-5.4", { fetchImpl });
  assert.equal(gated.status, "not-public");
  assert.equal(gated.paramCountB, null);
  assert.match(gated.note, /401/);
  const offlineModel = await loadHuggingFaceModel("https://huggingface.co/vendor/model", {
    fetchImpl: async () => { throw new Error("getaddrinfo ENOTFOUND huggingface.co"); },
  });
  assert.equal(offlineModel.status, "error");
  assert.match(offlineModel.note, /ENOTFOUND/);
});

// --- Type -----------------------------------------------------------------

test("catalogTypeFromModalities maps the models.dev modalities to the catalog types", () => {
  const type = (input, output = ["text"], id = "vendor/model") => catalogTypeFromModalities(devRow({ id, inputModalities: input, outputModalities: output }));
  assert.equal(type(["text"]), "text2text");
  assert.equal(type(["text", "image"]), "image2text");
  assert.equal(type(["text", "pdf"]), "image2text");
  assert.equal(type(["text", "image", "video"]), "image2text");
  assert.equal(type(["text"], ["text"], "Qwen/Qwen3-Embedding-8B"), "embedding");
  // A model that does not return text has no chat type.
  assert.equal(type(["text"], ["image"]), null);
  assert.equal(type(["audio"], ["text"]), null, "a speech-to-text model is not a chat model");
});

// --- Field comparison -----------------------------------------------------

test("compareEntry reports each field against each source that carries it", () => {
  const findings = compareEntry(entry(), devRow(), summary(), { aaVersion: AA_VERSION });

  // The entry and the models.dev row agree.
  assert.equal(finding(findings, "name", "models.dev").status, "match");
  assert.equal(finding(findings, "type", "models.dev").status, "match");
  assert.equal(finding(findings, "model_release_date", "models.dev").status, "match");
  assert.deepEqual(finding(findings, "context_window_K", "models.dev"), {
    field: "context_window_K", source: "models.dev", catalog: 1024, value: 1024, status: "match",
  });
  // Parameters come from Artificial Analysis only.
  assert.deepEqual(finding(findings, "param_count_B", "Artificial Analysis"), {
    field: "param_count_B", source: "Artificial Analysis", catalog: 753, value: 753, status: "match",
  });
  assert.equal(finding(findings, "param_count_B", "models.dev"), undefined);
  // The index is stored as an integer; the source value is rounded for the
  // comparison and kept raw in the note.
  assert.deepEqual(finding(findings, AA_INDEX_FIELD, "Artificial Analysis"), {
    field: AA_INDEX_FIELD, source: "Artificial Analysis", catalog: 32, value: 32, status: "match", note: "31.55 on Artificial Analysis",
  });
  assert.deepEqual(finding(findings, AA_VERSION_FIELD, "Artificial Analysis"), {
    field: AA_VERSION_FIELD, source: "Artificial Analysis", catalog: AA_VERSION, value: AA_VERSION, status: "match",
  });
  assert.equal(finding(findings, "aa_slug", "Artificial Analysis").status, "match");
  // The entry has no prices, so no price finding exists.
  assert.equal(findings.some((item) => item.field.includes("price")), false);
});

test("compareEntry compares the authority exactly and Artificial Analysis inside a tolerance", () => {
  // models.dev is the authority. A context of 1024000 tokens is 1000K, and
  // the catalog value of 1024 is a difference.
  const authority = compareEntry(entry(), devRow({ contextTokens: 1024000 }), null);
  assert.deepEqual(finding(authority, "context_window_K", "models.dev"), {
    field: "context_window_K", source: "models.dev", catalog: 1024, value: 1000, status: "differ",
  });

  // Artificial Analysis is a cross-check. 1000000 tokens (976.6K) is the same
  // "1M" context that the catalog writes as 1024: inside the 5% tolerance.
  const cross = compareEntry(entry(), null, summary(), { aaVersion: AA_VERSION });
  assert.equal(finding(cross, "context_window_K", "Artificial Analysis").status, "match");
  assert.equal(finding(cross, "context_window_K", "Artificial Analysis").value, 976.5625);
  const other = compareEntry(entry(), null, summary(aaRow({ contextTokens: 262144 })), { aaVersion: AA_VERSION });
  assert.equal(finding(other, "context_window_K", "Artificial Analysis").status, "differ");
});

test("compareEntry accepts a month-only date from models.dev", () => {
  const findings = compareEntry(
    entry({ model_release_date: "2025-09-11" }),
    devRow({ releaseDate: "2025-09" }),
    null,
  );
  assert.equal(finding(findings, "model_release_date", "models.dev").status, "match");
  const otherMonth = compareEntry(entry({ model_release_date: "2025-10-11" }), devRow({ releaseDate: "2025-09" }), null);
  assert.equal(finding(otherMonth, "model_release_date", "models.dev").status, "differ");
});

test("compareEntry compares the name and the chat type with the authority", () => {
  const findings = compareEntry(
    entry({ name: "GLM-5.3", type: "image2text" }),
    devRow({ name: "GLM 5.3", inputModalities: ["text"] }),
    null,
  );
  assert.deepEqual(finding(findings, "name", "models.dev"), {
    field: "name", source: "models.dev", catalog: "GLM-5.3", value: "GLM 5.3", status: "differ",
  });
  assert.deepEqual(finding(findings, "type", "models.dev"), {
    field: "type", source: "models.dev", catalog: "image2text", value: "text2text", status: "differ",
  });

  // A catalog type that is not a chat type (audio) is not compared.
  const audio = compareEntry(entry({ type: "audio" }), devRow(), null);
  assert.equal(finding(audio, "type", "models.dev"), undefined);
});

test("compareEntry makes no date finding when Artificial Analysis has no date", () => {
  // A leaderboard row has no release date.
  const findings = compareEntry(entry(), devRow(), summary(aaRow({ releaseDate: null })), { aaVersion: AA_VERSION });
  assert.equal(finding(findings, "model_release_date", "Artificial Analysis"), undefined);
});

test("compareEntry prices use the models.dev row of the entry", () => {
  const findings = compareEntry(
    entry({ input_price_per_million_tokens: 1.4, output_price_per_million_tokens: 4.5, cached_input_price_per_million_tokens: 0.26, cache_write_price_per_million_tokens: 0.3 }),
    devRow({ inputPrice: 1.4, outputPrice: 4.4, cacheReadPrice: 0.26, cacheWritePrice: null }),
    null,
  );
  assert.equal(finding(findings, "input_price_per_million_tokens", "models.dev").status, "match");
  assert.equal(finding(findings, "output_price_per_million_tokens", "models.dev").status, "differ");
  assert.equal(finding(findings, "cached_input_price_per_million_tokens", "models.dev").status, "match");
  // The catalog has a cache-write price and models.dev does not.
  assert.equal(finding(findings, "cache_write_price_per_million_tokens", "models.dev").status, "missing-source");
});

test("compareEntry names the side that is missing a value", () => {
  const findings = compareEntry(
    entry({ param_count_B: null, [AA_INDEX_FIELD]: 12, [AA_VERSION_FIELD]: null }),
    devRow(),
    summary(aaRow({ intelligenceIndex: null })),
    { aaVersion: AA_VERSION },
  );
  assert.deepEqual(finding(findings, "param_count_B", "Artificial Analysis"), {
    field: "param_count_B", source: "Artificial Analysis", catalog: null, value: 753, status: "missing-catalog",
  });
  assert.deepEqual(finding(findings, AA_INDEX_FIELD, "Artificial Analysis"), {
    field: AA_INDEX_FIELD, source: "Artificial Analysis", catalog: 12, value: null, status: "missing-source",
    note: "Artificial Analysis publishes no index for this model",
  });
});

test("compareEntry reports the index version of the snapshot", () => {
  const old = compareEntry(entry({ [AA_VERSION_FIELD]: "4.0.0" }), null, summary(), { aaVersion: AA_VERSION });
  assert.deepEqual(finding(old, AA_VERSION_FIELD, "Artificial Analysis"), {
    field: AA_VERSION_FIELD, source: "Artificial Analysis", catalog: "4.0.0", value: AA_VERSION, status: "differ",
  });
  const absent = compareEntry(entry({ [AA_VERSION_FIELD]: null }), null, summary(), { aaVersion: AA_VERSION });
  assert.deepEqual(finding(absent, AA_VERSION_FIELD, "Artificial Analysis"), {
    field: AA_VERSION_FIELD, source: "Artificial Analysis", catalog: null, value: AA_VERSION, status: "missing-catalog",
  });
  // Without the version of the snapshot, the script cannot compare the field.
  const unknown = compareEntry(entry({ [AA_VERSION_FIELD]: "4.0.0" }), null, summary());
  assert.equal(finding(unknown, AA_VERSION_FIELD, "Artificial Analysis"), undefined);

  // The catalog names a version for an index that Artificial Analysis does
  // not have.
  const stale = compareEntry(entry({ [AA_INDEX_FIELD]: null }), null, summary(aaRow({ intelligenceIndex: null })), { aaVersion: AA_VERSION });
  assert.deepEqual(finding(stale, AA_VERSION_FIELD, "Artificial Analysis"), {
    field: AA_VERSION_FIELD, source: "Artificial Analysis", catalog: AA_VERSION, value: null, status: "differ",
  });
});

test("compareEntry reports a model that a source does not have an authority row for", () => {
  const none = compareEntry(entry(), null, null);
  assert.deepEqual(finding(none, "model", "models.dev"), {
    field: "model", source: "models.dev", catalog: "zai-org/GLM-5.3", value: null, status: "not-found",
  });
  assert.deepEqual(finding(none, "model", "Artificial Analysis"), {
    field: "model", source: "Artificial Analysis", catalog: "glm-5-3", value: null, status: "not-found",
  });
  assert.equal(none.length, 2, "a model that is absent has no field findings");

  // Other providers list the model. Their rows are not an authority.
  const reseller = compareEntry(entry(), null, null, { otherProviders: ["poe", "302ai"] });
  assert.equal(finding(reseller, "model", "models.dev").note, "models.dev lists this model only for: poe, 302ai");

  // An entry without an AA slug makes no claim about Artificial Analysis:
  // no "model not found" finding. A model that is found by name suggests its slug.
  const noSlug = compareEntry(entry({ aa_slug: null }), devRow(), summary(), { aaVersion: AA_VERSION });
  assert.equal(finding(noSlug, "model", "Artificial Analysis"), undefined);
  assert.deepEqual(finding(noSlug, "aa_slug", "Artificial Analysis"), {
    field: "aa_slug", source: "Artificial Analysis", catalog: null, value: "glm-5-3", status: "missing-catalog",
  });
});

test("compareEntry flags a slug that Artificial Analysis lists under another name", () => {
  const findings = compareEntry(
    entry({ aa_slug: "hermes-4-llama-3-1-70b-reasoning" }),
    null,
    summary(aaRow({ slug: "hermes-4-llama-3-1-70b", variantSlug: "hermes-4-llama-3-1-70b" })),
  );
  assert.deepEqual(finding(findings, "aa_slug", "Artificial Analysis"), {
    field: "aa_slug", source: "Artificial Analysis", catalog: "hermes-4-llama-3-1-70b-reasoning", value: "hermes-4-llama-3-1-70b", status: "differ",
  });
  // Artificial Analysis is the source of the slug. The catalog must have the
  // exact slug, also when only the spelling differs.
  const spelling = compareEntry(entry({ aa_slug: "GLM_5.3" }), null, summary(), { aaVersion: AA_VERSION });
  assert.equal(finding(spelling, "aa_slug", "Artificial Analysis").status, "differ");
});

test("hasDateSuffix follows the rule of the model loader", () => {
  assert.equal(hasDateSuffix("openai/gpt-4o-2024-11-20"), true, "an ISO date suffix");
  assert.equal(hasDateSuffix("deepseek-ai/DeepSeek-V4-Pro-0813"), true, "a month-and-day suffix");
  assert.equal(hasDateSuffix("deepseek-ai/DeepSeek-V4.1-Flash-1017"), true);
  assert.equal(hasDateSuffix("deepseek-ai/DeepSeek-V4.1-Flash"), false, "a generic id");
  assert.equal(hasDateSuffix("openai/gpt-4o"), false);
  // A trailing number that is not a valid date is not a date suffix.
  assert.equal(hasDateSuffix("vendor/model-1399"), false);
});

test("hasDatedSnapshots detects the dated snapshots of a model in the model list", () => {
  const index = buildArtificialAnalysisIndex([], [
    { slug: "deepseek-v4-1-flash", name: "DeepSeek V4.1 Flash 1214", deprecated: false, releaseDate: "2026-12-14", creatorSlug: "deepseek", creatorName: "DeepSeek", modelNames: [] },
    { slug: "deepseek-v4-1-flash-1017", name: "DeepSeek V4.1 Flash 1017", deprecated: true, releaseDate: "2026-10-17", creatorSlug: "deepseek", creatorName: "DeepSeek", modelNames: [] },
    { slug: "gpt-4o", name: "GPT-4o (Nov '24)", deprecated: true, releaseDate: "2024-11-20", creatorSlug: "openai", creatorName: "OpenAI", modelNames: [] },
    { slug: "gpt-4o-2024-05-13", name: "GPT-4o (May '24)", deprecated: true, releaseDate: "2024-05-13", creatorSlug: "openai", creatorName: "OpenAI", modelNames: [] },
    { slug: "gpt-4o-mini", name: "GPT-4o mini", deprecated: true, releaseDate: "2024-07-18", creatorSlug: "openai", creatorName: "OpenAI", modelNames: [] },
    { slug: "glm-5-4", name: "GLM-5.4", deprecated: false, releaseDate: "2026-12-02", creatorSlug: "zai", creatorName: "Z.ai", modelNames: [] },
  ]);
  // A slug that starts with the slug of the model and ends with a date.
  assert.equal(hasDatedSnapshots("deepseek-v4-1-flash", index), true);
  assert.equal(hasDatedSnapshots("gpt-4o", index), true);
  // A dated snapshot has no snapshot of its own, and a name that only starts
  // with the slug (gpt-4o-mini) is not a snapshot.
  assert.equal(hasDatedSnapshots("deepseek-v4-1-flash-1017", index), false);
  assert.equal(hasDatedSnapshots("glm-5-4", index), false);
});

test("planEntryUpdates takes the date from Artificial Analysis for a generic entry with a newer snapshot", () => {
  const before = entry({ model_id: "deepseek-ai/DeepSeek-V4.1-Flash", name: "DeepSeek V4.1 Flash", aa_slug: "deepseek-v4-1-flash", model_release_date: "2026-09-10" });
  const row = devRow({ id: "deepseek-ai/DeepSeek-V4.1-Flash", name: "DeepSeek V4.1 Flash", releaseDate: "2026-09-10" });
  const aa = summary(aaRow({ slug: "deepseek-v4-1-flash", variantSlug: null, name: "DeepSeek V4.1 Flash 1214 (Max)", releaseName: "DeepSeek V4.1 Flash 1214", releaseDate: "2026-12-14", intelligenceIndex: 40.64 }));
  const changes = planEntryUpdates(before, row, aa, { aaVersion: AA_VERSION, dateFollowsArtificialAnalysis: true });
  assert.deepEqual(planned(changes, "model_release_date"), { field: "model_release_date", from: "2026-09-10", to: "2026-12-14" });
  // Without the rule, models.dev stays the authority for the date.
  assert.equal(planned(planEntryUpdates(before, row, aa, { aaVersion: AA_VERSION }), "model_release_date"), undefined);

  // The report does not compare the date with models.dev for that entry.
  const findings = compareEntry(before, row, aa, { aaVersion: AA_VERSION, dateFollowsArtificialAnalysis: true });
  assert.equal(finding(findings, "model_release_date", "models.dev"), undefined);
  assert.equal(finding(findings, "model_release_date", "Artificial Analysis").status, "differ");
});

// --- Planned changes ------------------------------------------------------

test("planEntryUpdates lists each value that the authorities change", () => {
  const before = entry({
    name: "GLM-5.3",
    type: "image2text",
    model_release_date: "2026-08-18",
    context_window_K: 1024,
    param_count_B: 753,
    [AA_INDEX_FIELD]: 45,
    [AA_VERSION_FIELD]: "4.0.0",
    input_price_per_million_tokens: 4,
    output_price_per_million_tokens: 20,
    cached_input_price_per_million_tokens: 0.4,
    cache_write_price_per_million_tokens: 0.3,
  });
  const row = devRow({
    name: "GLM 5.3",
    inputModalities: ["text"],
    releaseDate: "2026-08-14",
    contextTokens: 1024000,
    inputPrice: 5,
    outputPrice: 30,
    cacheReadPrice: 0.5,
    cacheWritePrice: null,
  });
  const changes = planEntryUpdates(before, row, summary(), { aaVersion: AA_VERSION });
  const byField = Object.fromEntries(changes.map((change) => [change.field, change]));
  assert.deepEqual(Object.keys(byField).sort(), [
    AA_VERSION_FIELD, AA_INDEX_FIELD, "cached_input_price_per_million_tokens", "context_window_K",
    "input_price_per_million_tokens", "model_release_date", "name", "output_price_per_million_tokens", "type",
  ]);
  assert.deepEqual(byField.name, { field: "name", from: "GLM-5.3", to: "GLM 5.3" });
  assert.deepEqual(byField.type, { field: "type", from: "image2text", to: "text2text" });
  assert.deepEqual(byField.model_release_date, { field: "model_release_date", from: "2026-08-18", to: "2026-08-14" });
  assert.deepEqual(byField.context_window_K, { field: "context_window_K", from: 1024, to: 1000 });
  assert.deepEqual(byField.input_price_per_million_tokens, { field: "input_price_per_million_tokens", from: 4, to: 5 });
  assert.deepEqual(byField.output_price_per_million_tokens, { field: "output_price_per_million_tokens", from: 20, to: 30 });
  assert.deepEqual(byField.cached_input_price_per_million_tokens, { field: "cached_input_price_per_million_tokens", from: 0.4, to: 0.5 });
  // models.dev has no cache-write price: the catalog keeps its value.
  assert.equal(byField.cache_write_price_per_million_tokens, undefined);
  assert.deepEqual(byField[AA_INDEX_FIELD], { field: AA_INDEX_FIELD, from: 45, to: 32 });
  assert.deepEqual(byField[AA_VERSION_FIELD], { field: AA_VERSION_FIELD, from: "4.0.0", to: AA_VERSION });
  // The parameter count and the slug come from other sources.
  assert.equal(byField.param_count_B, undefined);
  assert.equal(byField.aa_slug, undefined);

  // After the changes, the comparison has no finding for the values that the
  // authorities give. Two findings stay: a price without a source value, and
  // the release date, where Artificial Analysis does not agree with models.dev.
  const after = compareEntry(applyUpdates(before, changes), row, summary(), { aaVersion: AA_VERSION });
  assert.deepEqual(
    after.filter((item) => item.status !== "match").map((item) => `${item.field}:${item.status}`).sort(),
    ["cache_write_price_per_million_tokens:missing-source", "model_release_date:differ"].sort(),
  );
  assert.deepEqual(planEntryUpdates(applyUpdates(before, changes), row, summary(), { aaVersion: AA_VERSION }), [], "a second run plans no change");
});

test("planEntryUpdates keeps a value when the authority has none", () => {
  // A month-only date agrees with the date of the catalog.
  const partialDate = planEntryUpdates(entry({ model_release_date: "2025-09-11" }), devRow({ releaseDate: "2025-09" }), null);
  assert.equal(planned(partialDate, "model_release_date"), undefined);
  // No models.dev row: the fields of models.dev do not change.
  const noRow = planEntryUpdates(entry({ name: "Other name", model_release_date: "2020-01-01" }), null, null);
  assert.deepEqual(noRow.map((change) => change.field), []);
});

test("planEntryUpdates clears the index and the version when Artificial Analysis has no index", () => {
  const changes = planEntryUpdates(
    entry({ [AA_INDEX_FIELD]: 12, [AA_VERSION_FIELD]: "4.0.0" }),
    null,
    summary(aaRow({ intelligenceIndex: null })),
    { aaVersion: AA_VERSION },
  );
  assert.deepEqual(changes, [
    { field: AA_INDEX_FIELD, from: 12, to: null },
    { field: AA_VERSION_FIELD, from: "4.0.0", to: null },
  ]);
});

test("planEntryUpdates leaves the index alone when Artificial Analysis does not have the model", () => {
  const kept = planEntryUpdates(entry({ [AA_INDEX_FIELD]: 12, [AA_VERSION_FIELD]: "4.0.0" }), null, null, { aaVersion: AA_VERSION });
  assert.deepEqual(kept, []);
  // An entry without the version field gets the field with a null value.
  const withoutVersion = entry({ [AA_INDEX_FIELD]: null });
  delete withoutVersion[AA_VERSION_FIELD];
  assert.deepEqual(planEntryUpdates(withoutVersion, null, null, { aaVersion: AA_VERSION }), [
    { field: AA_VERSION_FIELD, from: null, to: null, added: true },
  ]);
});

test("planEntryUpdates does not write a version when the snapshot version is unknown", () => {
  const changes = planEntryUpdates(entry({ [AA_INDEX_FIELD]: 45, [AA_VERSION_FIELD]: "4.0.0" }), null, summary(), {});
  assert.deepEqual(changes.map((change) => change.field), [AA_INDEX_FIELD]);
});

test("planEntryUpdates takes the slug from Artificial Analysis", () => {
  // Artificial Analysis renamed the slug.
  const renamed = planEntryUpdates(entry({ aa_slug: "hermes-4-llama-3-1-70b-reasoning" }), null, summary(aaRow({ slug: "hermes-4-llama-3-1-70b" })), { aaVersion: AA_VERSION });
  assert.deepEqual(planned(renamed, "aa_slug"), { field: "aa_slug", from: "hermes-4-llama-3-1-70b-reasoning", to: "hermes-4-llama-3-1-70b" });
  // The catalog has no slug. Artificial Analysis has the model (found by name).
  const added = planEntryUpdates(entry({ aa_slug: null, [AA_INDEX_FIELD]: null, [AA_VERSION_FIELD]: null }), null, summary(), { aaVersion: AA_VERSION });
  assert.deepEqual(planned(added, "aa_slug"), { field: "aa_slug", from: null, to: "glm-5-3" });
  // The slug agrees, or Artificial Analysis does not have the model: no change.
  assert.equal(planned(planEntryUpdates(entry(), null, summary()), "aa_slug"), undefined);
  assert.equal(planned(planEntryUpdates(entry({ aa_slug: "gone" }), null, null), "aa_slug"), undefined);
});

test("applyUpdates keeps the field order of the catalog and puts the version after the index", () => {
  const source = entry({ [AA_INDEX_FIELD]: 45 });
  delete source[AA_VERSION_FIELD];
  const updated = applyUpdates(source, [
    { field: AA_INDEX_FIELD, from: 45, to: 32 },
    { field: AA_VERSION_FIELD, from: null, to: AA_VERSION, added: true },
    { field: "name", from: "GLM-5.3", to: "GLM 5.3" },
  ]);
  assert.deepEqual(Object.keys(updated), Object.keys(entry()));
  assert.equal(updated[AA_INDEX_FIELD], 32);
  assert.equal(updated[AA_VERSION_FIELD], AA_VERSION);
  assert.equal(updated.name, "GLM 5.3");
  assert.equal(updated.model_id, "zai-org/GLM-5.3", "a field without a change keeps its value");

  assert.throws(
    () => applyUpdates({ name: "x", model_id: "vendor/x" }, []),
    /vendor\/x: the entry has no AA_intelligence_index field/,
  );
});

// --- Catalog coverage -----------------------------------------------------

const catalogEntries = [
  entry(),
  entry({ name: "GLM-5.4", model_id: "zai-org/GLM-5.4", huggingface_url: "https://huggingface.co/zai-org/GLM-5.4", aa_slug: "glm-5-4" }),
  entry({ name: "Hermes-4-405B", aa_slug: null, model_id: "NousResearch/Hermes-4-405B", huggingface_url: "https://huggingface.co/inception42/hermes-4-405b" }),
];

const providerRows = [
  devRow(),
  devRow({ id: "inception42/Hermes-4-405B", name: "Hermes-4-405B" }),
  devRow({ id: "zai-org/GLM-5.3-Chat", canonicalId: null, name: "A different model with a longer name", releaseDate: "2026-08-20" }),
  devRow({ id: "zai-org/GLM-5.5", canonicalId: null, name: "GLM-5.5", releaseDate: "2027-01-05" }),
  devRow({ id: "Qwen/Qwen3-Embedding-8B", canonicalId: null, name: "Qwen3-Embedding-8B", releaseDate: "2025-06-05" }),
  devRow({ id: "nvidia/qwen-image", canonicalId: null, inputModalities: ["text"], outputModalities: ["image"] }),
  devRow({ provider: "openai", id: "gpt-5.4", canonicalId: null }),
];

test("findCatalogCandidates lists the chat models of a provider that the catalog does not have", () => {
  const candidates = findCatalogCandidates(providerRows, catalogEntries, "nebius");
  assert.deepEqual(candidates.map((row) => row.id), ["zai-org/GLM-5.5", "zai-org/GLM-5.3-Chat"]);
  // Newest first, and never a model of another provider, an embedding model,
  // or a model that does not return text.
  assert.equal(candidates[0].releaseDate, "2027-01-05");
  assert.deepEqual(findCatalogCandidates(providerRows, [catalogEntries[1], catalogEntries[2]], "nebius").map((row) => row.id), ["zai-org/GLM-5.5", "zai-org/GLM-5.3-Chat", "zai-org/GLM-5.3"]);
});

test("findUnlistedEntries lists the catalog entries that a provider does not offer", () => {
  const unlisted = findUnlistedEntries(catalogEntries, providerRows, "nebius");
  // GLM-5.3 and Hermes-4-405B match by base name; GLM-5.4 has no row.
  assert.deepEqual(unlisted.map((item) => item.model_id), ["zai-org/GLM-5.4"]);
});

test("formatTokensK prints a token count in K units", () => {
  assert.equal(formatTokensK(1048576), "1024");
  assert.equal(formatTokensK(1000000), "976.6");
  assert.equal(formatTokensK(131072), "128");
  assert.equal(formatTokensK(null), "-");
});

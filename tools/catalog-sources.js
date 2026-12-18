#!/usr/bin/env node
// ZebraBench — model catalog source cache.
//
// Downloads the public data the model catalog is built from and keeps a local
// copy, so a cross-check does not need the network on every run. The cache
// lives in workspace/cache/ (gitignored). Each download has one file and
// one entry in the manifest: url, etag, fetchedAt, checkedAt, sha256, bytes.
//
// Sources:
//   models.dev           https://models.dev/api.json
//                        One JSON object keyed by provider. Each provider lists
//                        its models with release date, limits, cost, and
//                        modalities.
//   Artificial Analysis  https://artificialanalysis.ai/leaderboards/models
//                        The public leaderboard page. It embeds one row per
//                        model variant (reasoning effort) in its Next.js
//                        payload. The legacy /api/v2/data/* API was retired on
//                        2026-11-04 and the V2 API needs a key, so the page is
//                        the source that works without one.
//                        A model that the leaderboard no longer lists (it is
//                        deprecated there) is read from its own model page,
//                        https://artificialanalysis.ai/models/<slug>.
//   Artificial Analysis
//                        model list        https://artificialanalysis.ai/api/nav
//                                           One JSON object with a `releases`
//                                           array. It names every model, also a
//                                           model that the leaderboard does not
//                                           list. It has no index values.
//
// A cached copy is reused without a network request until it is older than
// DEFAULT_MAX_AGE_HOURS. After that the script sends the stored ETag with
// If-None-Match. A 304 response keeps the copy. A 200 response replaces it.
// When the download fails and a copy exists, the script uses that copy and
// returns a warning. When no copy exists, the script throws an error.
//
// Usage (prints the cache status):
//   node tools/catalog-sources.js [--refresh]
//
// Zero dependencies; requires Node 18+ for global fetch.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const projectRoot = path.join(__dirname, "..");
const DEFAULT_CACHE_DIR = path.join(projectRoot, "workspace", "cache");
const MANIFEST_FILE = "manifest.json";
const MANIFEST_VERSION = 1;
const DEFAULT_MAX_AGE_HOURS = 24 * 7;
const FETCH_TIMEOUT_MS = 60_000;

const SOURCES = {
  modelsDev: {
    key: "modelsDev",
    label: "models.dev",
    url: "https://models.dev/api.json",
    file: "models-dev.json",
    accept: "application/json",
  },
  artificialAnalysis: {
    key: "artificialAnalysis",
    label: "Artificial Analysis",
    url: "https://artificialanalysis.ai/leaderboards/models",
    file: "artificial-analysis-leaderboard.html",
    accept: "text/html",
  },
  artificialAnalysisModelList: {
    key: "artificialAnalysisModelList",
    label: "Artificial Analysis model list",
    url: "https://artificialanalysis.ai/api/nav",
    file: "artificial-analysis-model-list.json",
    accept: "application/json",
  },
};

const ARTIFICIAL_ANALYSIS_MODEL_URL = "https://artificialanalysis.ai/models/";

// A download failed and no cached copy can replace it. `status` is the HTTP
// status when the server answered, or null for a network failure.
class DownloadError extends Error {
  constructor(url, reason, status = null) {
    super(`Unable to download ${url}: ${reason}`);
    this.name = "DownloadError";
    this.url = url;
    this.status = status;
  }
}

// --- Manifest -------------------------------------------------------------

function manifestPath(cacheDir) {
  return path.join(cacheDir, MANIFEST_FILE);
}

function readManifest(cacheDir) {
  const file = manifestPath(cacheDir);
  if (!fs.existsSync(file)) return { version: MANIFEST_VERSION, sources: {} };
  try {
    const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    if (manifest == null || typeof manifest !== "object") throw new Error("not an object");
    return { version: MANIFEST_VERSION, sources: manifest.sources ?? {} };
  } catch {
    // A damaged manifest is not worth stopping for: the next download
    // rewrites it.
    return { version: MANIFEST_VERSION, sources: {} };
  }
}

function writeManifestEntry(cacheDir, key, meta) {
  const manifest = readManifest(cacheDir);
  manifest.sources[key] = meta;
  const file = manifestPath(cacheDir);
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(manifest, null, 2)}\n`);
  fs.renameSync(`${file}.tmp`, file);
}

// --- Cached download ------------------------------------------------------

function sha256(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function readTextIfExists(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function writeFileAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, text);
  fs.renameSync(`${file}.tmp`, file);
}

// A cached copy counts only when the manifest has an entry for it and the
// file still hashes to the recorded value.
function readCachedCopy(cacheDir, entry) {
  const meta = readManifest(cacheDir).sources[entry.key] ?? null;
  const text = readTextIfExists(path.join(cacheDir, entry.file));
  if (text == null || meta == null || meta.sha256 !== sha256(text)) return null;
  return { meta, text };
}

function ageHours(fromIso, nowMs) {
  const fromMs = Date.parse(fromIso);
  return Number.isFinite(fromMs) ? (nowMs - fromMs) / 3_600_000 : Infinity;
}

// Downloads `entry.url` or reuses its cached copy. Returns one of:
//   "cache"         fresh copy, no network request
//   "revalidated"   the server answered 304, the copy is still current
//   "downloaded"    a new copy replaced the old one
//   "stale-cache"   the download failed, the old copy is returned with a warning
// Throws DownloadError when the download fails and no copy exists.
async function loadCachedText(entry, options = {}) {
  const {
    refresh = false,
    maxAgeHours = DEFAULT_MAX_AGE_HOURS,
    fetchImpl = globalThis.fetch,
    cacheDir = DEFAULT_CACHE_DIR,
    now = () => Date.now(),
  } = options;

  fs.mkdirSync(cacheDir, { recursive: true });
  const cached = readCachedCopy(cacheDir, entry);

  const stale = (warning) => ({ entry, status: "stale-cache", meta: cached.meta, text: cached.text, warning });
  if (!refresh && cached && ageHours(cached.meta.fetchedAt, now()) < maxAgeHours) {
    return { entry, status: "cache", meta: cached.meta, text: cached.text, warning: null };
  }

  const headers = { Accept: entry.accept };
  if (cached && cached.meta.etag) headers["If-None-Match"] = cached.meta.etag;

  let response;
  try {
    response = await fetchImpl(entry.url, {
      headers: new Headers(headers),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (error) {
    if (cached) return stale(downloadWarning(entry.url, error.message, cached.meta));
    throw new DownloadError(entry.url, error.message);
  }

  if (response.status === 304 && cached) {
    const meta = { ...cached.meta, checkedAt: new Date(now()).toISOString() };
    writeManifestEntry(cacheDir, entry.key, meta);
    return { entry, status: "revalidated", meta, text: cached.text, warning: null };
  }

  let text;
  try {
    text = await response.text();
  } catch (error) {
    if (cached) return stale(downloadWarning(entry.url, error.message, cached.meta));
    throw new DownloadError(entry.url, error.message);
  }

  if (!response.ok) {
    const reason = `${response.status} ${response.statusText}`.trim();
    if (cached) return stale(downloadWarning(entry.url, reason, cached.meta));
    throw new DownloadError(entry.url, reason, response.status);
  }

  const meta = {
    url: entry.url,
    etag: response.headers.get("etag"),
    fetchedAt: new Date(now()).toISOString(),
    checkedAt: new Date(now()).toISOString(),
    sha256: sha256(text),
    bytes: Buffer.byteLength(text),
  };
  writeFileAtomic(path.join(cacheDir, entry.file), text);
  writeManifestEntry(cacheDir, entry.key, meta);
  return { entry, status: "downloaded", meta, text, warning: null };
}

function downloadWarning(url, reason, meta) {
  return `Unable to download ${url}: ${reason}. This report uses the cached copy from ${meta.fetchedAt}.`;
}

// --- models.dev -----------------------------------------------------------

// Flattens the provider-keyed payload into one array. One element is one
// provider row for one model. The same model can have a row for many
// providers, and the rows can disagree (a provider can cap the context).
function parseModelsDev(json) {
  if (json == null || typeof json !== "object" || Array.isArray(json)) {
    throw new Error("models.dev: expected an object keyed by provider.");
  }
  const models = [];
  for (const [provider, payload] of Object.entries(json)) {
    for (const [modelKey, raw] of Object.entries(payload?.models ?? {})) {
      models.push({
        provider,
        id: raw.id ?? modelKey,
        canonicalId: raw.canonical_model_id ?? null,
        name: raw.name ?? null,
        releaseDate: raw.release_date ?? null,
        contextTokens: toNumber(raw.limit?.context),
        outputTokens: toNumber(raw.limit?.output),
        inputModalities: modalities(raw.modalities?.input),
        outputModalities: modalities(raw.modalities?.output),
        inputPrice: toNumber(raw.cost?.input),
        outputPrice: toNumber(raw.cost?.output),
        cacheReadPrice: toNumber(raw.cost?.cache_read),
        cacheWritePrice: toNumber(raw.cost?.cache_write),
      });
    }
  }
  if (models.length === 0) throw new Error("models.dev: the payload lists no models.");
  return models;
}

// True when the row accepts text and returns text: a chat model.
function isModelsDevChatModel(model) {
  return model.inputModalities.includes("text") && model.outputModalities.includes("text");
}

function modalities(value) {
  return Array.isArray(value) ? value.map((item) => String(item)) : [];
}

// --- Artificial Analysis --------------------------------------------------

// Pulls the Next.js flight payload out of the page and returns every parsed
// row. Rows the page writes in another format (component references, module
// ids) are skipped.
function parseNextFlight(html) {
  const chunks = [];
  const pushPattern = /self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g;
  let match;
  while ((match = pushPattern.exec(html)) !== null) {
    chunks.push(JSON.parse(`"${match[1]}"`));
  }
  const rows = [];
  for (const line of chunks.join("").split("\n")) {
    const separator = line.indexOf(":");
    if (separator === -1 || !/^[0-9a-f]+$/.test(line.slice(0, separator))) continue;
    try {
      rows.push(JSON.parse(line.slice(separator + 1)));
    } catch {
      // Not a JSON row (a module or component reference). Skip it.
    }
  }
  return rows;
}

function isArtificialAnalysisRow(value) {
  return value != null && typeof value === "object" && !Array.isArray(value)
    && typeof value.release === "object" && value.release != null
    && "intelligenceIndex" in value;
}

// Normalizes one embedded model row. `slug` is the model (release) slug that
// the catalog stores as aa_slug. A row for a reasoning-effort variant has its
// own `slug` (kept as variantSlug) and the same release slug.
function toArtificialAnalysisRow(row) {
  return {
    slug: row.release?.slug ?? row.slug ?? null,
    variantSlug: row.slug ?? null,
    name: row.name ?? null,
    suffix: row.suffix ?? null,
    releaseName: row.release?.name ?? null,
    releaseDate: row.releaseDate ?? null,
    deprecated: row.deprecated === true,
    intelligenceIndex: toNumber(row.intelligenceIndex),
    parameters: toNumber(row.parameters),
    contextTokens: toNumber(row.contextWindowTokens),
    isOpenWeights: row.isOpenWeights === true,
    inputPrice: toNumber(row.price1mInputTokens),
    outputPrice: toNumber(row.price1mOutputTokens),
    cacheHitPrice: toNumber(row.cacheHitPrice),
    cacheWritePrice: toNumber(row.cacheWritePrice),
    weightsUrl: row.modelWeightsSourceUrl ?? null,
  };
}

function parseArtificialAnalysis(html) {
  const rows = [];
  const seen = new Set();
  const visit = (value) => {
    if (value == null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (!isArtificialAnalysisRow(item)) {
          // A flight row is an array whose model list sits in an object
          // element, so an element that is not a model is still visited.
          visit(item);
          continue;
        }
        const key = item.id ?? `${item.release.slug}|${item.slug ?? ""}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const row = toArtificialAnalysisRow(item);
        if (row.slug) rows.push(row);
      }
      return;
    }
    for (const child of Object.values(value)) visit(child);
  };
  for (const parsed of parseNextFlight(html)) visit(parsed);
  if (rows.length === 0) {
    throw new Error("Artificial Analysis: no model rows found in the page. The page format changed.");
  }
  return rows;
}

// Folds the variant rows of one model into one summary. `intelligenceIndex`
// is the highest index of its variants, because that is the number the
// leaderboard lists for the model. It is null when no variant has a number.
function summarizeArtificialAnalysis(rows) {
  const summary = {
    slug: null,
    name: null,
    releaseDate: null,
    deprecated: false,
    intelligenceIndex: null,
    variants: [],
    parameters: null,
    contextTokens: null,
    weightsUrl: null,
  };
  for (const row of rows) {
    if (!summary.slug) summary.slug = row.slug;
    if (!summary.name) summary.name = row.releaseName ?? row.name;
    if (!summary.releaseDate) summary.releaseDate = row.releaseDate;
    if (row.weightsUrl != null && !summary.weightsUrl) summary.weightsUrl = row.weightsUrl;
    summary.deprecated = summary.deprecated || row.deprecated;
    if (summary.parameters == null) summary.parameters = row.parameters;
    if (summary.contextTokens == null) summary.contextTokens = row.contextTokens;
    summary.variants.push({ slug: row.variantSlug, suffix: row.suffix, intelligenceIndex: row.intelligenceIndex });
    if (row.intelligenceIndex != null && (summary.intelligenceIndex == null || row.intelligenceIndex > summary.intelligenceIndex)) {
      summary.intelligenceIndex = row.intelligenceIndex;
    }
  }
  return summary;
}

// Reads the model list of Artificial Analysis: one element for each model
// (release), with the slug, the name, and the date. A list row without a slug
// is skipped.
function parseArtificialAnalysisModelList(json) {
  if (!Array.isArray(json?.releases)) {
    throw new Error("Artificial Analysis model list: expected a `releases` array.");
  }
  const releases = json.releases.flatMap((release) => {
    if (release?.slug == null) return [];
    return [{
      slug: String(release.slug),
      name: release.name ?? null,
      deprecated: release.deprecated === true,
      releaseDate: release.releaseDate ?? null,
      creatorSlug: release.creator?.slug ?? null,
      creatorName: release.creator?.name ?? null,
      modelNames: Array.isArray(release.modelNames) ? release.modelNames.map(String) : [],
    }];
  });
  if (releases.length === 0) throw new Error("Artificial Analysis model list: the payload lists no models.");
  return releases;
}

function artificialAnalysisModelEntry(slug) {
  return {
    key: `artificialAnalysisModel:${slug}`,
    label: "Artificial Analysis model page",
    url: `${ARTIFICIAL_ANALYSIS_MODEL_URL}${slug}`,
    file: path.join("artificial-analysis-models", `${slug}.html`),
    accept: "text/html",
  };
}

// Reads one model page and returns the rows of that model. `found` is false
// when Artificial Analysis has no page for the slug. `status` is the download
// status: "cache", "revalidated", "downloaded", or "stale-cache".
async function loadArtificialAnalysisModel(slug, options = {}) {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(String(slug))) {
    throw new Error(`Invalid Artificial Analysis slug: ${slug}`);
  }
  const entry = artificialAnalysisModelEntry(slug);
  let loaded;
  try {
    loaded = await loadCachedText(entry, options);
  } catch (error) {
    if (error instanceof DownloadError && error.status === 404) {
      return { slug, found: false, status: "not-found", meta: null, rows: [], warning: null };
    }
    throw error;
  }
  const wanted = normalizeSlug(slug);
  const all = parseArtificialAnalysis(loaded.text);
  const rows = all.filter((row) => normalizeSlug(row.slug) === wanted);
  // Artificial Analysis renames slugs and redirects the old page to the new
  // model. A page whose rows belong to one other model is that redirect: the
  // page's own model comes first.
  const canonicalSlug = rows.length > 0 ? slug : (all.length > 0 ? all[0].slug : null);
  const pageRows = rows.length > 0 ? rows : all.filter((row) => row.slug === canonicalSlug);
  return { slug, canonicalSlug, found: true, status: loaded.status, meta: loaded.meta, rows: pageRows, warning: loaded.warning };
}

// --- Sources --------------------------------------------------------------

function normalizeSlug(value) {
  return String(value).toLowerCase().replaceAll("_", "-");
}

// The leaderboard names the version of its index in an `evaluations` object,
// for example "Artificial Analysis Intelligence Index v5.0.2". Other indexes
// (Progress Index, Decision Index) have labels of the same shape. Returns the
// version without the "v", or null when the page does not name the index.
const INTELLIGENCE_INDEX_LABEL = /^Artificial Analysis Intelligence Index v(\d+(?:\.\d+)*)$/i;

function parseArtificialAnalysisIndexVersion(html) {
  let version = null;
  const visit = (value) => {
    if (version != null || value == null) return;
    if (typeof value === "string") {
      const match = INTELLIGENCE_INDEX_LABEL.exec(value.trim());
      if (match) version = match[1];
      return;
    }
    if (typeof value !== "object") return;
    for (const child of Array.isArray(value) ? value : Object.values(value)) {
      visit(child);
      if (version != null) return;
    }
  };
  for (const row of parseNextFlight(html)) visit(row);
  return version;
}

function toNumber(value) {
  if (value == null || value === "" || typeof value === "boolean") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

// Loads one of SOURCES. `data` is the parsed content: the models.dev rows or
// the Artificial Analysis rows. `indexVersion` is the version of the
// Artificial Analysis Intelligence Index that the page names, or null.
async function loadSource(key, options = {}) {
  const entry = SOURCES[key];
  if (!entry) throw new Error(`Unknown source ${key}. Known sources: ${Object.keys(SOURCES).join(", ")}.`);
  const loaded = await loadCachedText(entry, options);

  let data;
  let indexVersion = null;
  try {
    if (key === "modelsDev") {
      data = parseModelsDev(JSON.parse(loaded.text));
    } else if (key === "artificialAnalysisModelList") {
      data = parseArtificialAnalysisModelList(JSON.parse(loaded.text));
    } else {
      data = parseArtificialAnalysis(loaded.text);
      indexVersion = parseArtificialAnalysisIndexVersion(loaded.text);
    }
  } catch (error) {
    throw new Error(`Unable to read ${entry.label} from ${entry.url}: ${error.message}`);
  }
  return { source: entry, status: loaded.status, meta: loaded.meta, text: loaded.text, data, indexVersion, warning: loaded.warning };
}

// --- CLI ------------------------------------------------------------------

function cachedFileFor(key) {
  if (key.startsWith("artificialAnalysisModel:")) {
    return path.join("artificial-analysis-models", `${key.slice("artificialAnalysisModel:".length)}.html`);
  }
  return SOURCES[key]?.file ?? null;
}

function printStatus(cacheDir = DEFAULT_CACHE_DIR) {
  const manifest = readManifest(cacheDir);
  const keys = Object.keys(manifest.sources);
  if (keys.length === 0) {
    console.log(`The cache is empty: ${cacheDir}`);
    return;
  }
  console.log(`Cache: ${cacheDir}`);
  for (const key of keys) {
    const meta = manifest.sources[key];
    const file = cachedFileFor(key);
    const copy = file == null ? null : readTextIfExists(path.join(cacheDir, file));
    const state = copy != null && sha256(copy) === meta.sha256 ? "ok" : "MISSING OR CHANGED";
    const fetched = meta.fetchedAt ?? "-";
    const checked = meta.checkedAt ?? "-";
    console.log(`  ${key.padEnd(44)} ${state.padEnd(18)} fetched ${fetched}  checked ${checked}  ${meta.bytes ?? "-"} bytes  sha256 ${String(meta.sha256 ?? "").slice(0, 12)}`);
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    const text = fs.readFileSync(__filename, "utf8");
    console.log(text.slice(text.indexOf("// Usage ("), text.indexOf("// Zero dependencies")).replace(/^\/\/ ?/gm, ""));
    return 0;
  }
  const refresh = args.includes("--refresh");
  let failed = false;
  for (const key of Object.keys(SOURCES)) {
    const result = await loadSource(key, { refresh });
    console.log(`${result.source.label}: ${result.status} · ${result.meta.fetchedAt} · ${result.data.length} rows · sha256 ${result.meta.sha256.slice(0, 12)}`);
    if (result.warning) {
      console.log(`  WARNING: ${result.warning}`);
      failed = true;
    }
  }
  printStatus();
  return failed ? 1 : 0;
}

if (require.main === module) {
  main()
    .then((code) => { process.exitCode = code; })
    .catch((error) => {
      console.error(`Error: ${error.message}`);
      process.exitCode = 1;
    });
}

module.exports = {
  DEFAULT_CACHE_DIR,
  DEFAULT_MAX_AGE_HOURS,
  DownloadError,
  SOURCES,
  isModelsDevChatModel,
  loadArtificialAnalysisModel,
  loadCachedText,
  loadSource,
  parseArtificialAnalysis,
  parseArtificialAnalysisIndexVersion,
  parseArtificialAnalysisModelList,
  parseModelsDev,
  parseNextFlight,
  readManifest,
  summarizeArtificialAnalysis,
};

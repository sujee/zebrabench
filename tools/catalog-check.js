#!/usr/bin/env node
// ZebraBench — model catalog cross-check and update.
//
// Compares data/models-generic.json and data/models-openai.json with cached
// copies of two public sources and reports every value that differs or is
// missing. With --write, it also writes the values of the authorities into the
// catalogs.
//
//   models.dev            is the authority for: name, type, release date,
//                         context window, and the prices that an entry has.
//   Artificial Analysis   is the authority for: AA_intelligence_index,
//                         AA_index_version, and aa_slug. It is a cross-check
//                         for: release date, context window, parameter count.
//
// The sources come from the local cache of tools/catalog-sources.js. A cached
// copy is reused until it is older than --max-age-hours. The script then asks
// the server if the copy changed (If-None-Match).
//
// Each catalog entry takes its models.dev values from one row: the row of the
// provider that serves the model (see AUTHORITY_PROVIDERS). A row of another
// provider (a reseller) is not an authority. When no authority row exists, the
// entry keeps its values. The other providers that list the model are shown in
// the JSON output, because their rows can disagree with each other.
//
// --write does not add or remove a model. It does not change vendor,
// huggingface_url, or param_count_B.
//
// The script also prints two coverage lists for one models.dev provider:
//   - the chat models of the provider that no catalog entry has
//   - the catalog entries that the provider does not list
// models.dev is not the provider. Confirm both lists with the live /models
// request of the provider before you add or remove a model.
//
// Usage:
//   node tools/catalog-check.js                    use the cached sources
//   node tools/catalog-check.js --refresh          ask the servers for changes first
//   node tools/catalog-check.js --all              also print the values that match
//   node tools/catalog-check.js --json             print the full report as JSON
//   node tools/catalog-check.js --write            write the values of the authorities
//   node tools/catalog-check.js --add ID           add one model of the provider to its catalog
//   node tools/catalog-check.js --provider NAME    provider for the coverage lists (default: nebius)
//   node tools/catalog-check.js --max-age-hours N  revalidate a cache older than N hours (default: 168)
//
// Exit status: 0 when the script ran. 1 for an error, or when --refresh could
// not reach a server and the report uses the old copy.
//
// Zero dependencies; requires Node 18+ for global fetch.

const fs = require("node:fs");
const path = require("node:path");
const {
  DEFAULT_MAX_AGE_HOURS,
  isModelsDevChatModel,
  loadArtificialAnalysisModel,
  loadSource,
  summarizeArtificialAnalysis,
} = require("./catalog-sources.js");

const projectRoot = path.join(__dirname, "..");

const CATALOG_FILES = ["data/models-generic.json", "data/models-openai.json"];

// The models.dev provider rows that give each catalog its values, in order of
// preference. The shared catalog holds the models of Nebius Token Factory and
// the OpenAI catalog holds OpenAI models. `huggingface` is the row of the model
// itself. When none of them lists the model, models.dev has no authority row
// for the entry.
const AUTHORITY_PROVIDERS = {
  "data/models-generic.json": ["nebius", "huggingface"],
  "data/models-openai.json": ["openai", "huggingface"],
};

const DEFAULT_COVERAGE_PROVIDER = "nebius";
const COVERAGE_CATALOGS = { nebius: "data/models-generic.json", openai: "data/models-openai.json" };

const MODELS_DEV = "models.dev";
const ARTIFICIAL_ANALYSIS = "Artificial Analysis";

// The catalog fields of the Artificial Analysis index. `AA_index_version` is
// the version of the index (for example "5.0.2"). An entry without an index
// has no version.
const AA_INDEX_FIELD = "AA_intelligence_index";
const AA_VERSION_FIELD = "AA_index_version";

// The catalog types of a chat model. The other types (audio, embedding) are
// not compared with models.dev.
const CHAT_TYPES = new Set(["text2text", "image2text"]);

// A catalog price field and the models.dev row field that holds its value.
// The shared catalog has no price fields: the provider sends its prices.
const PRICE_FIELDS = [
  ["input_price_per_million_tokens", "inputPrice"],
  ["output_price_per_million_tokens", "outputPrice"],
  ["cached_input_price_per_million_tokens", "cacheReadPrice"],
  ["cache_write_price_per_million_tokens", "cacheWritePrice"],
];

// Artificial Analysis is a cross-check for the context window and the
// parameter count. Two numbers are equal when they are inside this fraction
// of each other, because one source writes 1,000,000 tokens where a different
// source writes 1,048,576. models.dev is the authority, so its values are
// compared exactly.
const CROSS_CHECK_TOLERANCE = 0.05;

// The id rule of js/model-loader.js (normalizeModelId).
function normalizeId(value) {
  return String(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function baseName(value) {
  return normalizeId(String(value).split("/").at(-1));
}

function isEmbeddingId(value) {
  return /(^|[^a-z])(embedding|embeddings|embed)([^a-z]|$)/i.test(String(value));
}

const toK = (tokens) => (tokens == null ? null : tokens / 1024);

// The catalogs store a context window in K with at most six decimals
// (for example 1025.390625 for 1,050,000 tokens).
const toCatalogK = (tokens) => (tokens == null ? null : Number((tokens / 1024).toFixed(6)));

const isFullDate = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);

function formatTokensK(tokens) {
  if (tokens == null) return "-";
  return String(Number((tokens / 1024).toFixed(1)));
}

// --- models.dev matching --------------------------------------------------

// One map from a normalized key to the rows with that key. A row is stored
// under its id and under its canonical id, each with the full key and the
// base-name key.
function buildModelsDevIndex(models) {
  const keys = new Map();
  const add = (key, position) => {
    if (!key) return;
    if (!keys.has(key)) keys.set(key, []);
    keys.get(key).push(position);
  };
  models.forEach((model, position) => {
    for (const id of [model.id, model.canonicalId]) {
      if (id == null) continue;
      add(normalizeId(id), position);
      add(baseName(id), position);
    }
  });
  return { models, keys };
}

// Every models.dev row of a model, in the order of the source.
function findModelsDevMatches(entry, index) {
  const wanted = new Set([normalizeId(entry.model_id), baseName(entry.model_id)]);
  const positions = new Set();
  for (const key of wanted) {
    for (const position of index.keys.get(key) ?? []) positions.add(position);
  }
  return [...positions].sort((left, right) => left - right).map((position) => index.models[position]);
}

// The models.dev row that gives a catalog entry its values, or null when no
// authority provider lists the model. Inside a provider, a row whose id is
// the catalog model_id wins over a row that only shares the canonical id.
// Ties keep the order of the source.
function pickModelsDevRow(rows, authorityProviders, modelId = null) {
  // models.dev writes an OpenAI model as `gpt-5.6-sol`. The catalog writes
  // `openai/gpt-5.6-sol`, so the id matches with and without the organization.
  const wanted = modelId == null ? [] : [normalizeId(modelId), baseName(modelId)];
  const providerRank = (row) => authorityProviders.indexOf(row.provider);
  const idRank = (row) => (wanted.includes(normalizeId(row.id)) ? 0 : 1);
  return rows
    .filter((row) => providerRank(row) !== -1)
    .sort((left, right) => providerRank(left) - providerRank(right) || idRank(left) - idRank(right))[0] ?? null;
}

// The catalog type of a models.dev row, or null when the row is not a model
// of the catalog. An image, a video, a document, or an audio input makes a
// chat model multimodal (image2text).
function catalogTypeFromModalities(row) {
  if (isEmbeddingId(row.id)) return "embedding";
  if (!row.inputModalities.includes("text") || !row.outputModalities.includes("text")) return null;
  const richInput = ["image", "video", "pdf", "audio", "document"].some((modality) => row.inputModalities.includes(modality));
  return richInput ? "image2text" : "text2text";
}

// The keys that show that a catalog already has a model.
function buildCatalogKeys(entries) {
  const keys = new Set();
  for (const entry of entries) {
    for (const value of [entry.model_id, entry.huggingface_url, entry.name, entry.aa_slug]) {
      if (value == null || value === "") continue;
      keys.add(normalizeId(value));
      keys.add(baseName(value));
    }
  }
  return keys;
}

function catalogHasModel(keys, row) {
  return [row.id, row.canonicalId].some((id) => id != null && (keys.has(normalizeId(id)) || keys.has(baseName(id))));
}

// --- Artificial Analysis matching -----------------------------------------

// `bySlug` and `byName` come from the leaderboard rows. `byListName` and
// `releases` come from the model list, which names every model.
function buildArtificialAnalysisIndex(rows, releases = []) {
  const bySlug = new Map();
  const byName = new Map();
  for (const row of rows) {
    const slug = normalizeId(row.slug);
    if (!bySlug.has(slug)) bySlug.set(slug, []);
    bySlug.get(slug).push(row);
    for (const name of [row.releaseName, row.name]) {
      if (name == null) continue;
      const key = normalizeId(name);
      if (!byName.has(key)) byName.set(key, new Set());
      byName.get(key).add(slug);
    }
  }
  const byListName = new Map();
  const byRelease = new Map();
  for (const release of releases) {
    const slug = normalizeId(release.slug);
    byRelease.set(slug, release);
    if (release.name == null) continue;
    const key = normalizeId(release.name);
    if (!byListName.has(key)) byListName.set(key, new Set());
    byListName.get(key).add(slug);
  }
  return { bySlug, byName, byListName, releases: byRelease };
}

const onlySlug = (slugs) => (slugs && slugs.size === 1 ? [...slugs][0] : null);

// Finds the Artificial Analysis model of a catalog entry. `match` is "slug"
// when aa_slug is a model on the leaderboard, or "name" when the catalog name
// is the name of exactly one model. `source` is "leaderboard" or "model-list":
// the leaderboard gives the rows of the model, the model list gives only its
// slug.
function findArtificialAnalysisRelease(entry, index) {
  const slug = entry.aa_slug ?? null;
  if (slug && index.bySlug.has(normalizeId(slug))) {
    return { match: "slug", slug, rows: index.bySlug.get(normalizeId(slug)), source: "leaderboard" };
  }
  const nameKey = entry.name ? normalizeId(entry.name) : null;
  // A name is a match only when exactly one model has that name. The model
  // list has every model: when two models share the name there, the name is
  // not a match, also when the leaderboard lists only one of the two models.
  const listSlugs = nameKey ? (index.byListName.get(nameKey) ?? null) : null;
  const nameIsUnique = listSlugs == null || listSlugs.size === 1;
  const leaderboardSlug = nameIsUnique && nameKey ? onlySlug(index.byName.get(nameKey)) : null;
  if (leaderboardSlug) {
    return { match: "name", slug: [...index.bySlug.get(leaderboardSlug)][0].slug, rows: index.bySlug.get(leaderboardSlug), source: "leaderboard" };
  }
  const listSlug = onlySlug(listSlugs);
  if (listSlug) return { match: "name", slug: listSlug, rows: [], source: "model-list" };
  return { match: null, slug, rows: [], source: null };
}

// Finds the Artificial Analysis model of a models.dev row for a model that
// the catalog does not have. The row has no aa_slug, so the model is found in
// the model list: by the exact name, by the base name of the id when it is a
// slug, or by the longest name that starts the name of the row.
function findCandidateRelease(row, index) {
  if (row.name) {
    const exact = onlySlug(index.byListName.get(normalizeId(row.name)));
    if (exact) return { slug: exact, match: "name" };
  }
  const idKey = baseName(row.id);
  if (idKey && index.releases.has(idKey)) return { slug: idKey, match: "slug" };
  if (row.name) {
    const nameKey = normalizeId(row.name);
    let longest = null;
    for (const [key, slugs] of index.byListName) {
      if (key.length < nameKey.length && nameKey.startsWith(`${key}-`) && (!longest || key.length > longest.key.length)) {
        longest = { key, slugs };
      }
    }
    const prefixSlug = longest ? onlySlug(longest.slugs) : null;
    if (prefixSlug) return { slug: prefixSlug, match: "name-prefix" };
  }
  return null;
}

// True when a model id ends with a date: an ISO date (`-YYYY-MM-DD`) or a month
// and day (`-MMDD`). This is the rule of js/model-loader.js
// (stripModelDateSuffix). An id without a date suffix is a generic id.
function hasDateSuffix(modelId) {
  const value = String(modelId);
  if (/-\d{4}-\d{2}-\d{2}$/.test(value)) return true;
  const monthDay = value.match(/-(\d{2})(\d{2})$/);
  if (!monthDay) return false;
  const month = Number(monthDay[1]);
  const day = Number(monthDay[2]);
  return month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

// True when the model list has a dated snapshot of a model: a slug that starts
// with the slug of the model and ends with a date (2024-05-13 or 0613). A
// generic name refers to the latest snapshot, as on Artificial Analysis.
function hasDatedSnapshots(slug, index) {
  const key = normalizeId(slug);
  for (const release of index.releases.values()) {
    const other = normalizeId(release.slug);
    if (other === key || !other.startsWith(`${key}-`)) continue;
    if (/-\d{4}-\d{2}-\d{2}$/.test(other) || /-\d{4}$/.test(other)) return true;
  }
  return false;
}

// --- Field comparison -----------------------------------------------------

function withinTolerance(left, right, tolerance) {
  return Math.abs(left - right) <= tolerance * Math.max(Math.abs(left), Math.abs(right));
}

// models.dev stores some dates as YYYY-MM. Such a date agrees with a full
// date in that month.
function sameDate(catalog, value) {
  const left = String(catalog);
  const right = String(value);
  return left === right || (right.length === 7 && left.startsWith(right));
}

function compareValue(field, source, catalog, value, options = {}) {
  if (catalog == null && value == null) return null;
  let status;
  if (catalog == null) status = "missing-catalog";
  else if (value == null) status = "missing-source";
  else if (typeof catalog === "number" && typeof value === "number") {
    status = withinTolerance(catalog, value, options.tolerance ?? 0) ? "match" : "differ";
  } else status = sameDate(catalog, value) ? "match" : "differ";

  const finding = { field, source, catalog, value, status };
  if (options.note) finding.note = options.note;
  return finding;
}

function notFound(source, modelKey) {
  return { field: "model", source, catalog: modelKey, value: null, status: "not-found" };
}

function roundedIndex(aaSummary) {
  return aaSummary.intelligenceIndex == null ? null : Math.round(aaSummary.intelligenceIndex);
}

// Compares one catalog entry with its models.dev row and its Artificial
// Analysis summary. A source that does not have the model gives one "model"
// finding and no field findings. `options.aaVersion` is the index version of
// the Artificial Analysis snapshot. `options.otherProviders` lists the
// providers that have a row for the model without being an authority.
function compareEntry(entry, modelsDevRow, aaSummary, options = {}) {
  const findings = [];
  if (!modelsDevRow) {
    const finding = notFound(MODELS_DEV, entry.model_id);
    if (options.otherProviders?.length) {
      finding.note = `models.dev lists this model only for: ${options.otherProviders.join(", ")}`;
    }
    findings.push(finding);
  }
  if (!aaSummary && entry.aa_slug) findings.push(notFound(ARTIFICIAL_ANALYSIS, entry.aa_slug));

  if (modelsDevRow) {
    // The shared catalog has no price fields (the provider sends its prices),
    // so a field that the entry does not define is not compared.
    const add = (field, value, compare = {}) => {
      if (!(field in entry)) return;
      const finding = compareValue(field, MODELS_DEV, entry[field], value, compare);
      if (finding) findings.push(finding);
    };
    if (modelsDevRow.name != null) add("name", modelsDevRow.name);
    if (CHAT_TYPES.has(entry.type)) {
      const type = catalogTypeFromModalities(modelsDevRow);
      if (type) add("type", type);
    }
    // The date of a generic entry with a newer snapshot follows Artificial
    // Analysis, so models.dev is not compared for that date.
    if (!options.dateFollowsArtificialAnalysis) add("model_release_date", modelsDevRow.releaseDate);
    add("context_window_K", toCatalogK(modelsDevRow.contextTokens));
    for (const [field, key] of PRICE_FIELDS) add(field, modelsDevRow[key]);
  }

  if (aaSummary) {
    const add = (field, value, compare = {}) => {
      const finding = compareValue(field, ARTIFICIAL_ANALYSIS, entry[field], value, compare);
      if (finding) findings.push(finding);
    };
    // A leaderboard row has no release date. Only a model page has one, so a
    // missing date is not a finding.
    if (aaSummary.releaseDate != null) add("model_release_date", aaSummary.releaseDate);
    add("context_window_K", toK(aaSummary.contextTokens), { tolerance: CROSS_CHECK_TOLERANCE });
    add("param_count_B", aaSummary.parameters, { tolerance: CROSS_CHECK_TOLERANCE });

    // The catalog stores the index as an integer.
    const index = aaSummary.intelligenceIndex;
    const note = index == null
      ? "Artificial Analysis publishes no index for this model"
      : (Number.isInteger(index) ? null : `${index.toFixed(2)} on Artificial Analysis`);
    add(AA_INDEX_FIELD, roundedIndex(aaSummary), { note });

    const rounded = roundedIndex(aaSummary);
    if (rounded != null && options.aaVersion != null) {
      add(AA_VERSION_FIELD, options.aaVersion);
    } else if (rounded == null && entry[AA_VERSION_FIELD] != null) {
      // The catalog names a version for an index that Artificial Analysis
      // does not have.
      findings.push({ field: AA_VERSION_FIELD, source: ARTIFICIAL_ANALYSIS, catalog: entry[AA_VERSION_FIELD], value: null, status: "differ" });
    }

    // Artificial Analysis is the source of the slug. The catalog must have the
    // exact slug.
    add("aa_slug", aaSummary.slug);
  }
  return findings;
}

// --- Planned changes ------------------------------------------------------

// The changes that bring one catalog entry in line with the authorities. A
// field changes only when the authority has a value for it. `options.aaVersion`
// is the index version of the Artificial Analysis snapshot.
function planEntryUpdates(entry, modelsDevRow, aaSummary, options = {}) {
  const changes = [];
  // `added` is true for a field that the entry does not have before the change.
  const set = (field, to, added = false) => {
    const from = entry[field];
    if (from === to) return;
    const change = { field, from: added ? null : from, to };
    if (added) change.added = true;
    changes.push(change);
  };

  if (modelsDevRow) {
    if (modelsDevRow.name != null) set("name", modelsDevRow.name);
    if (CHAT_TYPES.has(entry.type)) {
      const type = catalogTypeFromModalities(modelsDevRow);
      if (type) set("type", type);
    }
    // A month-only date (YYYY-MM) agrees with the date of the catalog. The
    // date of a generic entry with a newer snapshot follows Artificial Analysis.
    if (!options.dateFollowsArtificialAnalysis && isFullDate(modelsDevRow.releaseDate)) {
      set("model_release_date", modelsDevRow.releaseDate);
    }
    if (modelsDevRow.contextTokens != null) set("context_window_K", toCatalogK(modelsDevRow.contextTokens));
    for (const [field, key] of PRICE_FIELDS) {
      if (field in entry && modelsDevRow[key] != null) set(field, modelsDevRow[key]);
    }
  }

  if (options.dateFollowsArtificialAnalysis && aaSummary && isFullDate(aaSummary.releaseDate)) {
    set("model_release_date", aaSummary.releaseDate);
  }

  if (aaSummary) {
    // Artificial Analysis is the source of the slug.
    if (aaSummary.slug != null) set("aa_slug", aaSummary.slug);
    const index = roundedIndex(aaSummary);
    set(AA_INDEX_FIELD, index);
    // Without the version of the snapshot, the script cannot write a version.
    if (index == null || options.aaVersion != null) {
      set(AA_VERSION_FIELD, index == null ? null : options.aaVersion, !(AA_VERSION_FIELD in entry));
    }
  }
  // Every entry has the version field, also an entry without an index.
  if (!(AA_VERSION_FIELD in entry) && !changes.some((change) => change.field === AA_VERSION_FIELD)) {
    changes.push({ field: AA_VERSION_FIELD, from: null, to: entry[AA_VERSION_FIELD] ?? null, added: true });
  }
  return changes;
}

// Applies planned changes to one entry and returns a new entry. The field
// order is the order of the catalog. AA_index_version follows
// AA_intelligence_index.
function applyUpdates(entry, changes) {
  if (!(AA_INDEX_FIELD in entry)) throw new Error(`${entry.model_id}: the entry has no ${AA_INDEX_FIELD} field.`);
  const update = new Map(changes.map((change) => [change.field, change.to]));
  const result = {};
  for (const [key, value] of Object.entries(entry)) {
    if (key === AA_VERSION_FIELD) continue;
    result[key] = update.has(key) ? update.get(key) : value;
    if (key === AA_INDEX_FIELD) {
      result[AA_VERSION_FIELD] = update.has(AA_VERSION_FIELD) ? update.get(AA_VERSION_FIELD) : (entry[AA_VERSION_FIELD] ?? null);
    }
  }
  return result;
}

function serializeCatalog(entries) {
  return `${JSON.stringify(entries, null, 2)}\n`;
}

// The new entries of each catalog and the changes that bring them there.
// `results` are the crossCheck() results of the same catalogs.
function planCatalogWrites(catalogs, results, options = {}) {
  // Each result carries the index version of the Artificial Analysis snapshot.
  const aaVersion = options.aaVersion ?? results.find((result) => result.aaVersion != null)?.aaVersion ?? null;
  return catalogs.map((catalog) => {
    const changes = [];
    const entries = catalog.entries.map((entry) => {
      const result = results.find((item) => item.file === catalog.file && item.entry === entry);
      const entryChanges = result
        ? planEntryUpdates(entry, result.modelsDevRow, result.artificialAnalysis.summary, {
          aaVersion,
          dateFollowsArtificialAnalysis: result.dateFollowsArtificialAnalysis,
        })
        : [];
      changes.push(...entryChanges.map((change) => ({ modelId: entry.model_id, ...change })));
      return entryChanges.length > 0 ? applyUpdates(entry, entryChanges) : entry;
    });
    // A new date can move an entry: the catalog stays in the order of its dates.
    return { file: catalog.file, entries: orderCatalogEntries(entries), changes };
  });
}

// Writes the planned entries of each catalog that has a change. The script
// writes a file only when it can reproduce the current text of the file
// exactly, so the diff shows only the values that changed.
function writeCatalogs(catalogs, results, options = {}) {
  const root = options.root ?? projectRoot;
  const aaVersion = options.aaVersion ?? results.find((result) => result.aaVersion != null)?.aaVersion ?? null;
  const needsVersion = aaVersion == null
    && results.some((result) => result.artificialAnalysis.summary?.intelligenceIndex != null);
  if (needsVersion) {
    throw new Error("The Artificial Analysis index version is not in the cached page. Run with --refresh, then run --write again.");
  }
  return planCatalogWrites(catalogs, results, { aaVersion }).map((plan) => {
    const catalog = catalogs.find((item) => item.file === plan.file);
    const next = serializeCatalog(plan.entries);
    // The file is written when a value changed or when an entry moved.
    const changed = next !== catalog.text;
    if (changed) {
      if (serializeCatalog(catalog.entries) !== catalog.text) {
        throw new Error(`${plan.file} is not in the catalog format. The script writes only a file that it can reproduce exactly.`);
      }
      fs.writeFileSync(path.join(root, plan.file), next);
    }
    return { file: plan.file, written: changed, changes: plan.changes };
  });
}

// --- Coverage -------------------------------------------------------------

// The chat models of one models.dev provider that no catalog entry has,
// newest first.
function findCatalogCandidates(models, entries, providerId) {
  const keys = buildCatalogKeys(entries);
  return models
    .filter((model) => model.provider === providerId
      && isModelsDevChatModel(model)
      && !isEmbeddingId(model.id)
      && !catalogHasModel(keys, model))
    .sort((left, right) => {
      const byDate = String(right.releaseDate ?? "").localeCompare(String(left.releaseDate ?? ""));
      return byDate !== 0 ? byDate : String(left.id).localeCompare(String(right.id));
    });
}

// The catalog entries that no row of one models.dev provider has.
function findUnlistedEntries(entries, models, providerId) {
  const index = buildModelsDevIndex(models.filter((model) => model.provider === providerId));
  return entries.filter((entry) => findModelsDevMatches(entry, index).length === 0);
}

// --- Models that the catalog does not have --------------------------------

// Adds the Artificial Analysis model of each candidate to its row, or null
// when Artificial Analysis has no model with the exact name. A match by the
// start of the name can be a different model (for example a "Healthcare"
// variant), so it gives no data. `nameStart` names that model.
async function describeCandidates(candidates, index, sourceOptions = {}) {
  const described = [];
  for (const row of candidates) {
    const found = findCandidateRelease(row, index);
    const exact = found != null && found.match !== "name-prefix";
    const model = exact ? await loadCandidateModel(found.slug, index, sourceOptions) : null;
    let artificialAnalysis = null;
    if (model) {
      const summary = summarizeArtificialAnalysis(model.rows);
      artificialAnalysis = {
        slug: model.slug,
        name: summary.name,
        match: found.match,
        deprecated: summary.deprecated,
        intelligenceIndex: summary.intelligenceIndex,
        releaseDate: summary.releaseDate,
        parameters: summary.parameters,
        weightsUrl: summary.weightsUrl,
        variants: summary.variants,
      };
    }
    described.push({
      ...row,
      artificialAnalysis,
      nameStart: found?.match === "name-prefix" ? { slug: found.slug } : null,
    });
  }
  return described;
}

// The rows of an Artificial Analysis model for a model that the catalog does
// not have: the rows of the leaderboard, or else the rows of the model page.
// Returns null when Artificial Analysis has no page for the slug.
async function loadCandidateModel(slug, index, sourceOptions) {
  const leaderboardRows = index.bySlug.get(normalizeId(slug));
  if (leaderboardRows && leaderboardRows.length > 0) {
    return { slug, rows: leaderboardRows, status: "leaderboard", warning: null };
  }
  const page = await loadArtificialAnalysisModel(slug, sourceOptions);
  if (!page.found || page.rows.length === 0) return null;
  return { slug: page.canonicalSlug ?? slug, rows: page.rows, status: page.status, warning: page.warning };
}

const HUGGING_FACE_API = "https://huggingface.co/api/models/";
const HUGGING_FACE_TIMEOUT_MS = 30_000;

// Reads the public model data of a Hugging Face repository: the parameter
// count from the safetensors index and the date of the repository. A
// repository that is not public, or a network failure, gives the status
// "not-public" or "error" and no values.
async function loadHuggingFaceModel(weightsUrl, options = {}) {
  const url = String(weightsUrl).replace(/\/+$/, "");
  const match = url.match(/^https?:\/\/huggingface\.co\/([^/]+)\/([^/]+)$/i);
  if (!match) {
    return { url: null, paramCountB: null, createdAt: null, status: "error", note: `${url} is not the URL of a Hugging Face model.` };
  }
  const result = { url, paramCountB: null, createdAt: null, status: "ok", note: null };
  let response;
  try {
    response = await (options.fetchImpl ?? globalThis.fetch)(`${HUGGING_FACE_API}${match[1]}/${match[2]}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(HUGGING_FACE_TIMEOUT_MS),
    });
  } catch (error) {
    return { ...result, status: "error", note: error.message };
  }
  if (!response.ok) return { ...result, status: "not-public", note: String(response.status) };

  let data;
  try {
    data = await response.json();
  } catch {
    return { ...result, status: "error", note: "The answer is not JSON." };
  }
  const total = Number(data?.safetensors?.total);
  // Three significant digits, as the catalog writes a parameter count.
  result.paramCountB = Number.isFinite(total) ? Number((total / 1_000_000_000).toPrecision(3)) : null;
  result.createdAt = typeof data?.createdAt === "string" ? data.createdAt.slice(0, 10) : null;
  return result;
}

// Builds the catalog entry of a models.dev row. `releaseSlug` is the slug of
// the model on Artificial Analysis and `aaSummary` its summary, or null when
// Artificial Analysis has no model with that name. `huggingface` is the
// loadHuggingFaceModel() result, or null. `prices` is true for a catalog with
// price fields (the OpenAI catalog).
function buildCatalogEntry({ modelsDevRow, releaseSlug, aaSummary, aaVersion, huggingface, prices = false }) {
  const type = catalogTypeFromModalities(modelsDevRow);
  if (type == null) {
    throw new Error(`${modelsDevRow.id} is not a text model on models.dev (${modelsDevRow.inputModalities.join("+")} -> ${modelsDevRow.outputModalities.join("+")}).`);
  }
  const index = aaSummary ? roundedIndex(aaSummary) : null;
  // models.dev lists the models of some providers without the organization
  // (for example `gpt-6.3-astra`). The catalog writes the id of the provider
  // with the organization of the canonical id. The canonical id itself is not
  // the id of the provider: `gpt-daybreak-red-latest` has the canonical id
  // `openai/gpt-5.6-cyber`.
  const organization = modelsDevRow.canonicalId?.includes("/") ? modelsDevRow.canonicalId.split("/")[0] : null;
  const modelId = modelsDevRow.id.includes("/") || !organization ? modelsDevRow.id : `${organization}/${modelsDevRow.id}`;
  const vendor = modelId.includes("/") ? modelId.split("/")[0] : null;
  const entry = {
    name: modelsDevRow.name,
    type,
    vendor,
    aa_slug: releaseSlug,
    [AA_INDEX_FIELD]: index,
    [AA_VERSION_FIELD]: index == null ? null : aaVersion,
    model_id: modelId,
    model_release_date: isFullDate(modelsDevRow.releaseDate) ? modelsDevRow.releaseDate : (aaSummary?.releaseDate ?? null),
    context_window_K: toCatalogK(modelsDevRow.contextTokens),
    huggingface_url: huggingface?.status === "ok" ? huggingface.url : null,
    param_count_B: huggingface?.paramCountB ?? aaSummary?.parameters ?? null,
  };
  if (prices) {
    // The field order of the OpenAI catalog.
    entry.input_price_per_million_tokens = modelsDevRow.inputPrice;
    entry.cached_input_price_per_million_tokens = modelsDevRow.cacheReadPrice;
    entry.cache_write_price_per_million_tokens = modelsDevRow.cacheWritePrice;
    entry.output_price_per_million_tokens = modelsDevRow.outputPrice;
  }
  return entry;
}

// Keeps the catalog in the order of the release dates, newest first. Entries
// with the same date keep their order. A model without a date goes to the end.
function orderCatalogEntries(entries) {
  const dateOf = (item) => (isFullDate(item.model_release_date) ? item.model_release_date : null);
  return [...entries].sort((left, right) => {
    const leftDate = dateOf(left);
    const rightDate = dateOf(right);
    if (leftDate === rightDate) return 0;
    if (leftDate == null) return 1;
    if (rightDate == null) return -1;
    return leftDate < rightDate ? 1 : -1;
  });
}

// Puts a new entry at its place in the catalog. The catalog is in the order
// of the release dates, newest first. A model without a date goes to the end.
function insertCatalogEntry(entries, entry) {
  const date = isFullDate(entry.model_release_date) ? entry.model_release_date : null;
  let position = entries.length;
  if (date != null) {
    const older = entries.findIndex((item) => isFullDate(item.model_release_date) && item.model_release_date < date);
    if (older !== -1) position = older;
  }
  return [...entries.slice(0, position), entry, ...entries.slice(position)];
}

// Adds one model of a models.dev provider to the catalog of that provider,
// and writes the catalog file. The entry takes its name, type, release date,
// and context window from models.dev. It takes its index, index version, and
// slug from Artificial Analysis. It takes its Hugging Face URL and its
// parameter count from Hugging Face. When Hugging Face has no public data for
// the model, the entry has no URL, and the parameter count comes from
// Artificial Analysis.
async function addCatalogModel(catalogs, sources, modelId, options = {}) {
  const providerId = options.providerId ?? DEFAULT_COVERAGE_PROVIDER;
  const file = COVERAGE_CATALOGS[providerId] ?? "data/models-generic.json";
  const catalog = catalogs.find((item) => item.file === file);
  if (!catalog) throw new Error(`${file} is not a catalog of this project.`);
  if (catalogHasModel(buildCatalogKeys(catalog.entries), { id: modelId, canonicalId: null })) {
    throw new Error(`${modelId} is in ${file}.`);
  }
  const row = sources.modelsDev.data.find((item) => item.provider === providerId && item.id === modelId);
  if (!row) throw new Error(`models.dev has no row for ${modelId} at ${providerId}.`);

  const sourceOptions = {
    maxAgeHours: options.maxAgeHours ?? DEFAULT_MAX_AGE_HOURS,
    fetchImpl: options.fetchImpl,
    cacheDir: options.cacheDir,
    now: options.now,
  };
  const index = buildArtificialAnalysisIndex(sources.artificialAnalysis.data, sources.artificialAnalysisModelList?.data ?? []);
  const found = findCandidateRelease(row, index);
  // A model is used only when its name is exact. A match by the start of the
  // name can be a different model (for example a "Healthcare" variant), so the
  // entry gets no slug and no index from it.
  const exact = found != null && found.match !== "name-prefix";
  // The model page has the link to the Hugging Face repository. A leaderboard
  // row has no link, so --add reads the model page.
  const page = exact ? await loadArtificialAnalysisModel(found.slug, sourceOptions) : null;
  const aaFound = Boolean(page?.found && page.rows.length > 0);
  const aaSummary = aaFound ? summarizeArtificialAnalysis(page.rows) : null;
  const releaseSlug = aaFound ? (page.canonicalSlug ?? found.slug) : null;
  const aaVersion = sources.artificialAnalysis.indexVersion ?? null;
  if (aaSummary?.intelligenceIndex != null && aaVersion == null) {
    throw new Error("The Artificial Analysis index version is not in the cached page. Run with --refresh, then run --add again.");
  }

  const warnings = [];
  if (!aaFound && found?.match === "name-prefix") {
    warnings.push(`Artificial Analysis has no model with the exact name "${row.name}". The entry has no aa_slug and no AA index. The closest model is "${found.slug}", found by the start of the name. Check that this is the same model.`);
  } else if (!aaFound) {
    warnings.push(`Artificial Analysis has no model with the name "${row.name}". The entry has no aa_slug and no AA index.`);
  }
  let huggingface = null;
  if (aaSummary?.weightsUrl) {
    huggingface = await loadHuggingFaceModel(aaSummary.weightsUrl, { fetchImpl: options.fetchImpl });
    if (huggingface.status !== "ok") {
      warnings.push(`Hugging Face does not give public data for ${huggingface.url} (${huggingface.note}). The entry has no huggingface_url. Its parameter count comes from Artificial Analysis.`);
    }
  } else if (aaFound && page.rows.some((candidate) => candidate.isOpenWeights)) {
    warnings.push("Artificial Analysis names no Hugging Face repository for this open-weights model. The entry has no huggingface_url.");
  }

  const entry = buildCatalogEntry({
    modelsDevRow: row,
    releaseSlug,
    aaSummary,
    aaVersion,
    huggingface,
    // The OpenAI catalog has price fields. They come from the models.dev row.
    prices: file === "data/models-openai.json",
  });
  const entries = insertCatalogEntry(catalog.entries, entry);
  if (serializeCatalog(catalog.entries) !== catalog.text) {
    throw new Error(`${file} is not in the catalog format. The script writes only a file that it can reproduce exactly.`);
  }
  fs.writeFileSync(path.join(options.root ?? projectRoot, file), serializeCatalog(entries));
  return { file, entry, position: entries.indexOf(entry), warnings };
}

// --- Cross-check ----------------------------------------------------------

function loadCatalogs(root = projectRoot) {
  return CATALOG_FILES.map((file) => {
    const text = fs.readFileSync(path.join(root, file), "utf8");
    const entries = JSON.parse(text);
    if (!Array.isArray(entries)) throw new Error(`${file} must contain an array of models.`);
    return { file, text, entries };
  });
}

// Reads the Artificial Analysis model of one entry, in this order: the slug
// on the leaderboard, the model page of the slug, the name on the leaderboard,
// and the model page of the slug that the model list gives for the name. The
// slug of the catalog is the first source, because a name can also be the
// name of a different model.
async function resolveArtificialAnalysis(entry, index, sourceOptions) {
  const direct = findArtificialAnalysisRelease(entry, index);
  if (direct.source === "leaderboard" && direct.match === "slug") {
    return { ...direct, requestedSlug: entry.aa_slug, source: "leaderboard", downloadStatus: null, warning: null };
  }

  let lastPage = null;
  const fromPage = async (slug, match) => {
    const page = await loadArtificialAnalysisModel(slug, sourceOptions);
    lastPage = page;
    if (!page.found || page.rows.length === 0) return null;
    return {
      match,
      slug: page.canonicalSlug,
      requestedSlug: slug,
      rows: page.rows,
      source: "model-page",
      downloadStatus: page.status,
      warning: page.warning,
    };
  };

  const slugPage = entry.aa_slug ? await fromPage(entry.aa_slug, "slug") : null;
  if (slugPage) return slugPage;
  if (direct.source === "leaderboard") {
    return { ...direct, requestedSlug: entry.aa_slug, source: "leaderboard", downloadStatus: null, warning: null };
  }
  const namePage = direct.match === "name" ? await fromPage(direct.slug, "name") : null;
  if (namePage) return namePage;
  return {
    match: null,
    slug: entry.aa_slug ?? null,
    requestedSlug: entry.aa_slug ?? null,
    rows: [],
    source: null,
    downloadStatus: lastPage ? lastPage.status : null,
    warning: lastPage?.warning ?? null,
  };
}

async function crossCheck(catalogs, sources, options = {}) {
  const sourceOptions = {
    maxAgeHours: options.maxAgeHours ?? DEFAULT_MAX_AGE_HOURS,
    fetchImpl: options.fetchImpl,
    cacheDir: options.cacheDir,
    now: options.now,
  };
  // `sources` holds the loadSource() results of modelsDev, artificialAnalysis,
  // and artificialAnalysisModelList.
  const modelsDevIndex = buildModelsDevIndex(sources.modelsDev.data);
  const aaIndex = buildArtificialAnalysisIndex(sources.artificialAnalysis.data, sources.artificialAnalysisModelList?.data ?? []);
  const aaVersion = sources.artificialAnalysis.indexVersion ?? null;

  const results = [];
  for (const { file, entries } of catalogs) {
    const authority = AUTHORITY_PROVIDERS[file] ?? [];
    for (const entry of entries) {
      const rows = findModelsDevMatches(entry, modelsDevIndex);
      const row = pickModelsDevRow(rows, authority, entry.model_id);
      const otherProviders = [...new Set(rows.filter((candidate) => !authority.includes(candidate.provider)).map((candidate) => candidate.provider))];
      const artificialAnalysis = await resolveArtificialAnalysis(entry, aaIndex, sourceOptions);
      const summary = artificialAnalysis.rows.length > 0
        ? summarizeArtificialAnalysis(artificialAnalysis.rows)
        : null;
      // A leaderboard row has no release date. The model list has the date of
      // every model, so the date of a leaderboard model comes from there.
      const release = summary && summary.releaseDate == null
        ? aaIndex.releases.get(normalizeId(artificialAnalysis.slug))
        : null;
      if (release?.releaseDate != null && summary) summary.releaseDate = release.releaseDate;
      // A generic name refers to the latest snapshot, as on Artificial
      // Analysis. When Artificial Analysis has dated snapshots of the model
      // and a later date than models.dev, the date follows Artificial Analysis.
      // The rule compares the two sources, not the date that is in the
      // catalog: the date in the catalog can already follow Artificial Analysis.
      // The rule applies only to a generic id (an id without a date suffix), and
      // only when models.dev gives a full date for the entry.
      const dateFollowsArtificialAnalysis = summary?.releaseDate != null
        && isFullDate(summary.releaseDate)
        && isFullDate(row?.releaseDate)
        && summary.releaseDate > row.releaseDate
        && !hasDateSuffix(entry.model_id)
        && artificialAnalysis.slug != null
        && hasDatedSnapshots(artificialAnalysis.slug, aaIndex);
      const compare = { aaVersion, otherProviders, dateFollowsArtificialAnalysis };
      const findings = compareEntry(entry, row, summary, compare);
      results.push({
        file,
        entry,
        aaVersion,
        dateFollowsArtificialAnalysis,
        modelsDev: row ? { provider: row.provider, id: row.id } : null,
        modelsDevRow: row,
        modelsDevProviders: [...new Set(rows.map((candidate) => candidate.provider))],
        otherProviders,
        artificialAnalysis: { ...artificialAnalysis, summary },
        findings,
      });
    }
  }
  return results;
}

function summarizeResults(results) {
  const byStatus = {};
  let findings = 0;
  let entriesWithFindings = 0;
  for (const result of results) {
    let hasFinding = false;
    for (const finding of result.findings) {
      if (finding.status === "match") continue;
      findings += 1;
      hasFinding = true;
      byStatus[finding.status] = (byStatus[finding.status] ?? 0) + 1;
    }
    if (hasFinding) entriesWithFindings += 1;
  }
  return { entries: results.length, entriesWithFindings, findings, byStatus };
}

// --- Text report ----------------------------------------------------------

function formatValue(field, value) {
  if (value == null) return "-";
  if (field === "context_window_K") return formatTokensK(value * 1024);
  return String(value);
}

function describeFinding(finding) {
  if (finding.status === "not-found") return formatValue(finding.field, finding.catalog);
  return `${formatValue(finding.field, finding.catalog)} -> ${formatValue(finding.field, finding.value)}`;
}

function describeModelsDev(result) {
  if (result.modelsDev) return `models.dev row: ${result.modelsDev.provider}`;
  if (result.otherProviders.length > 0) {
    return `models.dev: no row from ${(AUTHORITY_PROVIDERS[result.file] ?? []).join(" or ")} (other providers: ${result.otherProviders.join(", ")})`;
  }
  return "models.dev: no row for this model";
}

function printResults(results, { all }) {
  let printed = 0;
  for (const result of results) {
    const shown = result.findings.filter((finding) => all || finding.status !== "match");
    if (shown.length === 0) continue;
    printed += 1;
    const { entry, artificialAnalysis } = result;
    console.log(`\n  ${entry.model_id}`);
    const aa = artificialAnalysis.summary
      ? `Artificial Analysis: ${artificialAnalysis.summary.slug}${artificialAnalysis.source === "model-page" ? " (model page)" : ""}${artificialAnalysis.summary.deprecated ? " [deprecated]" : ""}`
      : "Artificial Analysis: no model for this entry";
    const dateNote = result.dateFollowsArtificialAnalysis ? "; the release date follows Artificial Analysis (latest snapshot)" : "";
    console.log(`    (${describeModelsDev(result)}; ${aa}${dateNote})`);
    const changeWidth = Math.max(...shown.map((finding) => describeFinding(finding).length));
    for (const finding of shown) {
      const note = finding.note ? `  (${finding.note})` : "";
      console.log(`    ${finding.field.padEnd(34)}${finding.source.padEnd(20)}${describeFinding(finding).padEnd(changeWidth + 2)}${finding.status}${note}`);
    }
  }
  return printed;
}

function printChanges(plans) {
  for (const plan of plans) {
    if (plan.changes.length === 0) continue;
    console.log(`\n  ${plan.file}`);
    let modelId = null;
    for (const change of plan.changes) {
      if (change.modelId !== modelId) {
        modelId = change.modelId;
        console.log(`    ${modelId}`);
      }
      const from = change.added ? "(no field)" : JSON.stringify(change.from);
      console.log(`      ${change.field.padEnd(34)}${from} -> ${JSON.stringify(change.to)}`);
    }
  }
}

function countChanges(plans) {
  const byField = {};
  const models = new Set();
  let total = 0;
  for (const plan of plans) {
    for (const change of plan.changes) {
      total += 1;
      models.add(`${plan.file}:${change.modelId}`);
      byField[change.field] = (byField[change.field] ?? 0) + 1;
    }
  }
  return { total, models: models.size, byField };
}

function printCoverage(candidates, unlisted, providerId) {
  console.log(`\nChat models that models.dev lists for ${providerId} and that no catalog entry has: ${candidates.length}`);
  for (const model of candidates) {
    const modalities = `${model.inputModalities.join("+")}->${model.outputModalities.join("+")}`;
    const aa = model.artificialAnalysis;
    const index = aa?.intelligenceIndex == null ? "-" : String(Math.round(aa.intelligenceIndex));
    const slug = aa
      ? `${aa.slug}${aa.deprecated ? " (deprecated)" : ""}`
      : (model.nameStart ? `-  (closest "${model.nameStart.slug}", by the start of the name)` : "-");
    console.log(`  ${model.id.padEnd(46)}${String(model.name ?? "-").padEnd(34)}${String(model.releaseDate ?? "-").padEnd(12)}${formatTokensK(model.contextTokens).padStart(7)}K  ${modalities.padEnd(24)}AA index ${index.padEnd(6)}${slug}`);
  }
  if (candidates.length > 0) console.log("  To add a model to the catalog: node tools/catalog-check.js --add <model id>");
  console.log(`\nCatalog entries that models.dev does not list for ${providerId}: ${unlisted.length}`);
  console.log(`  ${unlisted.map((entry) => entry.model_id).join(", ")}`);
}

// --- JSON report ----------------------------------------------------------

function sourceMeta(loaded) {
  return {
    status: loaded.status,
    url: loaded.source.url,
    fetchedAt: loaded.meta.fetchedAt,
    checkedAt: loaded.meta.checkedAt,
    sha256: loaded.meta.sha256,
    bytes: loaded.meta.bytes,
    rows: loaded.data.length,
    warning: loaded.warning,
  };
}

function toJsonReport({ catalogs, sources, results, candidates, unlisted, coverageProvider, plans }) {
  return {
    generatedAt: new Date().toISOString(),
    sources: {
      modelsDev: sourceMeta(sources.modelsDev),
      artificialAnalysis: { ...sourceMeta(sources.artificialAnalysis), indexVersion: sources.artificialAnalysis.indexVersion },
      artificialAnalysisModelList: sources.artificialAnalysisModelList?.source ? sourceMeta(sources.artificialAnalysisModelList) : { status: "unavailable", warning: sources.artificialAnalysisModelList?.warning ?? null },
    },
    catalog: catalogs.map(({ file, entries }) => ({ file, entries: entries.length })),
    summary: summarizeResults(results),
    plannedChanges: countChanges(plans),
    coverageProvider,
    results: results.map((result) => ({
      file: result.file,
      modelId: result.entry.model_id,
      name: result.entry.name ?? null,
      dateFollowsArtificialAnalysis: result.dateFollowsArtificialAnalysis,
      modelsDev: result.modelsDev,
      modelsDevProviders: result.modelsDevProviders,
      otherProviders: result.otherProviders,
      artificialAnalysis: result.artificialAnalysis.summary
        ? {
          slug: result.artificialAnalysis.slug,
          requestedSlug: result.artificialAnalysis.requestedSlug,
          match: result.artificialAnalysis.match,
          source: result.artificialAnalysis.source,
          deprecated: result.artificialAnalysis.summary.deprecated,
          intelligenceIndex: result.artificialAnalysis.summary.intelligenceIndex,
          variants: result.artificialAnalysis.summary.variants,
          downloadStatus: result.artificialAnalysis.downloadStatus,
          warning: result.artificialAnalysis.warning,
        }
        : null,
      findings: result.findings,
    })),
    changes: plans.flatMap((plan) => plan.changes.map((change) => ({ file: plan.file, ...change }))),
    candidates: candidates.map((model) => ({
      id: model.id,
      name: model.name,
      releaseDate: model.releaseDate,
      contextTokens: model.contextTokens,
      inputModalities: model.inputModalities,
      outputModalities: model.outputModalities,
      artificialAnalysis: model.artificialAnalysis ?? null,
      nameStart: model.nameStart ?? null,
    })),
    unlisted: unlisted.map((entry) => entry.model_id),
  };
}

// --- CLI ------------------------------------------------------------------

function parseArgs(argv) {
  const options = { refresh: false, all: false, json: false, write: false, add: null, coverageProvider: DEFAULT_COVERAGE_PROVIDER };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--refresh") options.refresh = true;
    else if (arg === "--all") options.all = true;
    else if (arg === "--json") options.json = true;
    else if (arg === "--write") options.write = true;
    else if (arg === "--add") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) throw new Error("Missing value for --add");
      options.add = value;
      i += 1;
    } else if (arg === "--provider" || arg === "--max-age-hours") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`Missing value for ${arg}`);
      i += 1;
      if (arg === "--provider") options.coverageProvider = value;
      else {
        const hours = Number(value);
        if (!Number.isFinite(hours) || hours < 0) throw new Error(`Invalid value for ${arg}: ${value}`);
        options.maxAgeHours = hours;
      }
    } else throw new Error(`Unknown option ${arg}`);
  }
  return options;
}

function usage() {
  const text = fs.readFileSync(__filename, "utf8");
  return text.slice(text.indexOf("// Usage:"), text.indexOf("// Exit status:")).replace(/^\/\/ ?/gm, "");
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    return 0;
  }

  const loadOptions = { refresh: options.refresh, maxAgeHours: options.maxAgeHours };
  const modelsDev = await loadSource("modelsDev", loadOptions);
  const artificialAnalysis = await loadSource("artificialAnalysis", loadOptions);
  // The model list is a help for the name lookup. Without it, the script
  // compares a name with the leaderboard only.
  let artificialAnalysisModelList;
  try {
    artificialAnalysisModelList = await loadSource("artificialAnalysisModelList", loadOptions);
  } catch (error) {
    artificialAnalysisModelList = { data: [], indexVersion: null, warning: error.message, unavailable: true };
  }
  const sources = { modelsDev, artificialAnalysis, artificialAnalysisModelList };
  const catalogs = loadCatalogs();

  // --add puts one model of the coverage provider into its catalog file.
  if (options.add) {
    const added = await addCatalogModel(catalogs, sources, options.add, { providerId: options.coverageProvider });
    if (options.json) {
      console.log(JSON.stringify(added, null, 2));
    } else {
      console.log(`Added ${added.entry.model_id} to ${added.file}.`);
      console.log(JSON.stringify(added.entry, null, 2));
      added.warnings.forEach((warning) => console.log(`WARNING: ${warning}`));
      console.log("Run node tools/catalog-check.js again, then run the live loading test of AGENTS.md.");
    }
    return 0;
  }

  const results = await crossCheck(catalogs, sources);
  const summary = summarizeResults(results);

  const coverageFile = COVERAGE_CATALOGS[options.coverageProvider] ?? "data/models-generic.json";
  const coverageEntries = catalogs.find((catalog) => catalog.file === coverageFile)?.entries ?? [];
  const allEntries = catalogs.flatMap((catalog) => catalog.entries);
  const aaIndex = buildArtificialAnalysisIndex(artificialAnalysis.data, artificialAnalysisModelList.data);
  const candidates = await describeCandidates(
    findCatalogCandidates(modelsDev.data, allEntries, options.coverageProvider),
    aaIndex,
    { maxAgeHours: options.maxAgeHours },
  );
  const unlisted = findUnlistedEntries(coverageEntries, modelsDev.data, options.coverageProvider);

  // --write writes the planned entries. Without --write the report shows how
  // many values --write would change.
  const written = options.write
    ? writeCatalogs(catalogs, results)
    : planCatalogWrites(catalogs, results).map((plan) => ({ file: plan.file, written: false, changes: plan.changes }));

  if (options.json) {
    console.log(JSON.stringify(toJsonReport({
      catalogs, sources, results, candidates, unlisted, coverageProvider: options.coverageProvider, plans: written,
    }), null, 2));
  } else {
    console.log("Model catalog cross-check\n");
    console.log("Sources");
    const loadedSources = artificialAnalysisModelList.unavailable
      ? [modelsDev, artificialAnalysis]
      : [modelsDev, artificialAnalysis, artificialAnalysisModelList];
    const labelWidth = Math.max(...loadedSources.map((loaded) => loaded.source.label.length)) + 2;
    for (const loaded of loadedSources) {
      const version = loaded === artificialAnalysis ? `  index version ${loaded.indexVersion ?? "not in the page"}` : "";
      console.log(`  ${loaded.source.label.padEnd(labelWidth)}${loaded.status.padEnd(13)}fetched ${loaded.meta.fetchedAt}  ${loaded.data.length} rows${version}  sha256 ${loaded.meta.sha256.slice(0, 12)}`);
      if (loaded.warning) console.log(`  WARNING: ${loaded.warning}`);
    }
    if (artificialAnalysisModelList.unavailable) {
      console.log(`  WARNING: The Artificial Analysis model list is not available: ${artificialAnalysisModelList.warning}`);
    }
    console.log("\nCatalog");
    for (const { file, entries } of catalogs) {
      console.log(`  ${file.padEnd(28)}${String(entries.length).padStart(3)} entries  values from the models.dev rows of: ${(AUTHORITY_PROVIDERS[file] ?? []).join(", ")}`);
    }
    const agree = summary.entries - summary.entriesWithFindings;
    const byStatus = Object.entries(summary.byStatus).map(([status, count]) => `${status} ${count}`).join("  ");
    console.log(`\nResult: ${summary.entries} entries. ${agree} agree with the sources on every compared field. ` +
      `${summary.entriesWithFindings} entries have ${summary.findings} findings.`);
    console.log(`  ${byStatus}`);
    console.log(`\nFindings${options.all ? "" : " (values that match are not printed; use --all to print them)"}`);
    printResults(results, { all: options.all });
    printCoverage(candidates, unlisted, options.coverageProvider);

    const counts = countChanges(written);
    const byField = Object.entries(counts.byField).map(([field, count]) => `${field} ${count}`).join(", ");
    console.log(`\n${options.write ? "Wrote" : "Values that --write changes"}: ${counts.total} in ${counts.models} entries.`);
    if (counts.total > 0) {
      console.log(`  ${byField}`);
      if (options.write) printChanges(written);
    }
  }

  // A requested refresh that fell back to the old copy did not do what was
  // asked for, so the run fails.
  const refreshFailed = options.refresh && Object.values(sources).some((loaded) => loaded.status === "stale-cache");
  return refreshFailed ? 1 : 0;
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
  AA_INDEX_FIELD,
  AA_VERSION_FIELD,
  AUTHORITY_PROVIDERS,
  CATALOG_FILES,
  addCatalogModel,
  applyUpdates,
  baseName,
  buildArtificialAnalysisIndex,
  buildCatalogEntry,
  buildModelsDevIndex,
  catalogTypeFromModalities,
  compareEntry,
  crossCheck,
  describeCandidates,
  findArtificialAnalysisRelease,
  findCatalogCandidates,
  findCandidateRelease,
  findModelsDevMatches,
  findUnlistedEntries,
  formatTokensK,
  hasDateSuffix,
  hasDatedSnapshots,
  insertCatalogEntry,
  loadCatalogs,
  loadHuggingFaceModel,
  normalizeId,
  orderCatalogEntries,
  pickModelsDevRow,
  planCatalogWrites,
  planEntryUpdates,
  summarizeResults,
  writeCatalogs,
};

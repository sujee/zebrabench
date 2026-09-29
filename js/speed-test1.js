// Zebra Bench — Speed Test 1 (and the shared benchmark UI layer).
//
// This single classic <script> (loaded with `defer`, after bench-utils.js,
// presets.js, and model-loader.js, and before thinking-test1.js) owns two
// things:
//
//   1. Shared model loading and selection state: the connection form, the
//      models table, model-selection buttons, and the load orchestration on
//      top of the model-loader.js pipeline. thinking-test1.js consumes these
//      globals (form, providerSelect, endpointInput, apiKeyInput, MODELS,
//      modelsLoading, connectionControls, modelSelectionButtons,
//      buildBenchmarkRequestBody, buildBenchmarkMessages,
//      formatBenchmarkResultStatus, isSpeedBenchmarkRunning, setStatus, …)
//      so it must load after this file.
//   2. Speed Test 1 itself: a raw output-speed benchmark that renders one
//      stacked panel per model with one tok/s bar per run plus an overall p50
//      reference line across the completed runs.
//
// Endpoint presets live in presets.js; the model catalog pipeline (the
// data/models-generic.json cross-reference) lives in model-loader.js;
// endpoint/streaming/summary/format helpers live in bench-utils.js.

const form = document.querySelector("#connection-form");
const tabs = [...document.querySelectorAll('[role="tab"]')];
const tabPanels = [...document.querySelectorAll('[role="tabpanel"]')];
const providerSelect = document.querySelector("#provider");
const endpointInput = document.querySelector("#endpoint");
const endpointHint = document.querySelector("#endpoint-hint");
const apiKeyInput = document.querySelector("#api-key");
const toggleKeyButton = document.querySelector("#toggle-key");
const loadButton = document.querySelector("#load-button");
const connectionControls = [providerSelect, endpointInput, apiKeyInput, toggleKeyButton];
const status = document.querySelector("#status");
const results = document.querySelector("#results");
const modelCount = document.querySelector("#model-count");
const tableHead = document.querySelector("#models-head");
const tableBody = document.querySelector("#models-body");
const exportModelsCsvButton = document.querySelector("#export-models-csv");
const exportModelsJsonButton = document.querySelector("#export-models-json");
const modelColumnOptions = document.querySelector("#model-column-options");
const showAllModelColumnsButton = document.querySelector("#show-all-model-columns");
const selectNewestModelsButton = document.querySelector("#select-newest-models");
const selectIntelligentModelsButton = document.querySelector("#select-intelligent-models");
const selectAllModelsButton = document.querySelector("#select-all-models");
const invertModelSelectionButton = document.querySelector("#invert-model-selection");
const selectNoModelsButton = document.querySelector("#select-no-models");
const modelSearchInput = document.querySelector("#model-search");
const modelSelectionButtons = [
  selectNewestModelsButton,
  selectIntelligentModelsButton,
  selectAllModelsButton,
  invertModelSelectionButton,
  selectNoModelsButton,
];

const columns = [
  { key: "selected", label: "Run" },
  { key: "modelId", label: "Model ID" },
  { key: "releaseDate", label: "Release date" },
  { key: "aaIndex", label: "AA Index" },
  { key: "contextWindow", label: "Context window" },
  { key: "parameterCount", label: "Parameters" },
  { key: "inputPrice", label: "Input / 1M" },
  { key: "cachedInputPrice", label: "Cached input / 1M" },
  { key: "cacheWritePrice", label: "Cache write / 1M" },
  { key: "outputPrice", label: "Output / 1M" },
  { key: "blendedPrice", label: "Blended / 1M (3 in + 1 out)" },
];
const modelColumnPreferenceKey = "zebrabench:model-columns:v1";
const modelDataColumns = columns.filter((column) => column.key !== "selected");
let visibleModelColumns = loadVisibleColumnSet(
  modelColumnPreferenceKey,
  modelDataColumns.map((column) => column.key),
);
// MODELS (js/model-loader.js) holds the loaded, enriched model rows; this file
// writes them via setModels() and reads them directly.
const modelTableSorter = createTableSorter({
  initialKey: "releaseDate",
  initialDirection: "descending",
  onSort: renderTable,
});
let modelsLoading = false;
let modelFilterText = "";
if (!visibleModelColumns.has(modelTableSorter.state.key)) {
  modelTableSorter.reset({ key: [...visibleModelColumns][0], direction: "ascending" });
}

// Reset the tests' option controls only when the provider value itself
// changes, so repeated endpoint edits within the same provider do not re-run
// the sweep.
let lastProviderDefaultsProvider = providerSelect.value;
function syncProviderDefaults() {
  if (providerSelect.value === lastProviderDefaultsProvider) return;
  lastProviderDefaultsProvider = providerSelect.value;
  applyProviderDefaults(providerSelect.value);
}

providerSelect.addEventListener("change", () => {
  const preset = endpointPresets[providerSelect.value];
  if (preset) {
    endpointInput.value = preset.endpoint;
    endpointHint.textContent = preset.hint;
  } else {
    endpointInput.value = "";
    endpointHint.textContent = "Enter a base URL or the full /models URL.";
    endpointInput.focus();
    endpointInput.select();
  }
  syncProviderDefaults();
});

endpointInput.addEventListener("input", () => {
  const normalizedEndpoint = endpointInput.value.trim().replace(/\/+$/, "");
  const matchingPreset = Object.entries(endpointPresets).find(([, preset]) => (
    preset.endpoint === normalizedEndpoint
  ));
  if (matchingPreset) {
    providerSelect.value = matchingPreset[0];
    endpointHint.textContent = matchingPreset[1].hint;
  } else {
    providerSelect.value = "custom";
    endpointHint.textContent = "Custom OpenAI-compatible API base URL.";
  }
  syncProviderDefaults();
});

tabs.forEach((tab) => {
  tab.addEventListener("click", () => setActiveTab(tab));
  tab.addEventListener("keydown", (event) => {
    const currentIndex = tabs.indexOf(tab);
    const keyTargets = {
      ArrowLeft: (currentIndex - 1 + tabs.length) % tabs.length,
      ArrowRight: (currentIndex + 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    };
    if (!(event.key in keyTargets)) return;
    event.preventDefault();
    const nextTab = tabs[keyTargets[event.key]];
    setActiveTab(nextTab);
    nextTab.focus();
  });
});
toggleKeyButton.addEventListener("click", () => {
  const shouldShow = apiKeyInput.type === "password";
  apiKeyInput.type = shouldShow ? "text" : "password";
  toggleKeyButton.textContent = shouldShow ? "Hide" : "Show";
  toggleKeyButton.setAttribute("aria-label", `${shouldShow ? "Hide" : "Show"} API key`);
});

selectNewestModelsButton.addEventListener("click", () => selectTopModels("releaseDate", 5));
selectIntelligentModelsButton.addEventListener("click", () => selectTopModels("aaIndex", 5));
selectAllModelsButton.addEventListener("click", () => setAllModelsSelected(true));
invertModelSelectionButton.addEventListener("click", invertModelSelection);
selectNoModelsButton.addEventListener("click", () => setAllModelsSelected(false));
modelSearchInput.addEventListener("input", () => {
  modelFilterText = modelSearchInput.value;
  renderTable();
});
exportModelsCsvButton.addEventListener("click", exportModelsCsv);
exportModelsJsonButton.addEventListener("click", exportModelsJson);
buildColumnPicker({
  columns: modelDataColumns,
  container: modelColumnOptions,
  visibleColumns: visibleModelColumns,
  onChange: onModelColumnVisibilityChange,
});
showAllModelColumnsButton.addEventListener("click", showAllModelColumns);
renderTable();
updateModelResultsState();

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!isSecureEndpoint(endpointInput.value)) {
    setStatus("Use an HTTPS endpoint (http://localhost is also allowed) so the API key isn't sent in cleartext.", true);
    return;
  }
  setStatus("Loading models…");
  setLoading(true);

  try {
    const modelReference = await loadModelReference(providerSelect.value);
    const returnedModels = await fetchProviderModels(
      endpointInput.value,
      providerSelect.value,
      apiKeyInput.value.trim(),
    );
    const {
      models: loadedModels,
      skippedEmbeddings,
      skippedNonText,
      crossReferenced: crossReferencedModels,
    } = enrichModels(returnedModels, modelReference);
    setModels(loadedModels);
    // Print every model returned by the endpoint to the console, one per line,
    // marking any that were filtered out (embedding, non-text, or known
    // non-chat models) and why.
    console.group(`[${APP_NAME}] ${returnedModels.length} model(s) returned by /models`);
    returnedModels.forEach((model, index) => {
      const id = model.id ?? model.model_id ?? model.name ?? "(no id)";
      const row = crossReferencedModels[index];
      if (row?.isEmbedding || row?.isNonChat || !row?.isTextModel) {
        const kind = row.isEmbedding
          ? "embedding model"
          : row.isNonChat
            ? "non-chat model"
            : `non-text model (${row.inputModalities.join("+")} → ${row.outputModalities.join("+")})`;
        const descriptor = model.type
          ?? model.model_type
          ?? model.task
          ?? model.metadata?.type
          ?? model.metadata?.task
          ?? model.pipeline_tag;
        console.log(`${index + 1}. ${id}  [FILTERED - ${kind}; descriptor: ${descriptor ?? "?"}]`);
      } else {
        console.log(`${index + 1}. ${id}`);
      }
    });
    console.groupEnd();
    modelTableSorter.reset({ key: "releaseDate", direction: "descending" });
    renderTable();
    results.hidden = false;
    if (typeof resetThinkingResults === "function") resetThinkingResults();
    if (typeof resetSpeedResults === "function") resetSpeedResults();
    if (typeof resetDecodeResults === "function") resetDecodeResults();
    if (typeof resetContextResults === "function") resetContextResults();
    if (typeof resetCacheResults === "function") resetCacheResults();
    updateSelectionCount();
    updateModelResultsState();
    const referenceMatches = MODELS.filter((model) => model.referenceMatched).length;
    const providerCatalog = providerCatalogFile(providerSelect.value);
    const catalogLabel = providerCatalog
      ? `${MODELS_GENERIC_FILE} + ${providerCatalog}`
      : MODELS_GENERIC_FILE;
    const skippedMessage = [
      skippedEmbeddings > 0
        ? `Skipped ${skippedEmbeddings} embedding model${skippedEmbeddings === 1 ? "" : "s"}.`
        : "",
      skippedNonText > 0
        ? `Skipped ${skippedNonText} non-text model${skippedNonText === 1 ? "" : "s"}.`
        : "",
    ].filter(Boolean).join(" ");
    setStatus(
      `Loaded ${MODELS.length} model${MODELS.length === 1 ? "" : "s"}; ${referenceMatches} matched ${catalogLabel}.${skippedMessage ? ` ${skippedMessage}` : ""}`,
    );
    results.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (error) {
    setModels([]);
    if (typeof resetThinkingResults === "function") resetThinkingResults();
    if (typeof resetSpeedResults === "function") resetSpeedResults();
    if (typeof resetDecodeResults === "function") resetDecodeResults();
    if (typeof resetContextResults === "function") resetContextResults();
    if (typeof resetCacheResults === "function") resetCacheResults();
    renderTable();
    updateSelectionCount();
    results.hidden = false;
    updateModelResultsState();
    const corsHint = error instanceof TypeError ? " The endpoint may not allow browser requests (CORS)." : "";
    setStatus(`${error.message || "Unable to load models."}${corsHint}`, true);
  } finally {
    setLoading(false);
  }
});

function setActiveTab(activeTab) {
  tabs.forEach((tab) => {
    const isActive = tab === activeTab;
    tab.setAttribute("aria-selected", String(isActive));
    tab.tabIndex = isActive ? 0 : -1;
  });
  tabPanels.forEach((panel) => {
    panel.hidden = panel.id !== activeTab.getAttribute("aria-controls");
  });
}

function isDecodeBenchmarkRunningSafely() {
  if (typeof isDecodeBenchmarkRunning !== "function") return false;
  try {
    return isDecodeBenchmarkRunning();
  } catch {
    return false;
  }
}

function isContextBenchmarkRunningSafely() {
  if (typeof isAnyContextBenchmarkRunning !== "function") return false;
  try {
    return isAnyContextBenchmarkRunning();
  } catch {
    return false;
  }
}

function isCacheBenchmarkRunningSafely() {
  if (typeof isCacheBenchmarkRunning !== "function") return false;
  try {
    return isCacheBenchmarkRunning();
  } catch {
    return false;
  }
}

let _warnedAboutMissingThinkingScript = false;
function isThinkingBenchmarkRunning() {
  try {
    return thinkingAbortController != null
      || isDecodeBenchmarkRunningSafely()
      || isCacheBenchmarkRunningSafely()
      || isContextBenchmarkRunningSafely();
  } catch (error) {
    if (!_warnedAboutMissingThinkingScript && error instanceof ReferenceError) {
      _warnedAboutMissingThinkingScript = true;
      console.warn(`[${APP_NAME}] thinking-test1.js failed to load; model selection locking against Thinking Test 1 is disabled.`);
    }
    return false;
  }
}

let _warnedAboutMissingSpeedScript = false;
function isSpeedBenchmarkRunning() {
  try {
    return speedAbortController != null
      || isDecodeBenchmarkRunningSafely()
      || isCacheBenchmarkRunningSafely()
      || isContextBenchmarkRunningSafely();
  } catch (error) {
    if (!_warnedAboutMissingSpeedScript && error instanceof ReferenceError) {
      _warnedAboutMissingSpeedScript = true;
      console.warn(`[${APP_NAME}] speed-test1.js failed to load; model selection locking against Speed Test 1 is disabled.`);
    }
    return false;
  }
}

function renderTable() {
  tableBody.replaceChildren();
  const displayedColumns = new Set(["selected", ...visibleModelColumns]);
  modelTableSorter.renderHeaders({
    container: tableHead,
    columns,
    columnAttr: "modelColumn",
    visibleColumns: displayedColumns,
  });

  const sortedModels = getVisibleSortedModels();

  sortedModels.forEach((model) => {
    const row = document.createElement("tr");
    columns.forEach(({ key }) => {
      const cell = document.createElement("td");
      cell.hidden = key !== "selected" && !visibleModelColumns.has(key);
      modelTableSorter.markCell(cell, key);
      if (key === "selected") {
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.className = "model-select";
        checkbox.checked = model.selected;
        checkbox.disabled = modelsLoading || isThinkingBenchmarkRunning() || isSpeedBenchmarkRunning();
        checkbox.setAttribute("aria-label", `Select ${model.modelId} for benchmarking`);
        checkbox.addEventListener("change", () => {
          model.selected = checkbox.checked;
          updateSelectionCount();
        });
        cell.append(checkbox);
        row.append(cell);
        return;
      }
      const rawValue = model[key];
      const displayValue = formatValue(key, rawValue);
      cell.textContent = displayValue;
      cell.title = displayValue;
      if (isMissing(rawValue)) {
        cell.classList.add("empty-value");
      }
      row.append(cell);
    });
    tableBody.append(row);
  });
}

function updateModelResultsState() {
  const hasModels = MODELS.length > 0;
  modelCount.textContent = `${MODELS.length} model${MODELS.length === 1 ? "" : "s"}`;
  exportModelsCsvButton.disabled = !hasModels;
  exportModelsJsonButton.disabled = !hasModels;
  updateModelSelectionButtons();
}

// Single place that decides the shared model-selection buttons' disabled state.
// "Select 5 newest" needs release dates and "Select top 5 intelligent" needs AA
// index scores, so each is also disabled when no loaded model carries that
// field. Every loading/running path calls this instead of toggling the buttons
// directly, so those availability rules are never overwritten.
function updateModelSelectionButtons(isRunning = false) {
  const disabled = MODELS.length === 0
    || modelsLoading
    || isRunning
    || isThinkingBenchmarkRunning()
    || isSpeedBenchmarkRunning();
  modelSelectionButtons.forEach((button) => { button.disabled = disabled; });
  selectNewestModelsButton.disabled = disabled || !hasAnyModelField(MODELS, "releaseDate");
  selectIntelligentModelsButton.disabled = disabled || !hasAnyModelField(MODELS, "aaIndex");
}

function getSortedModels(source = MODELS) {
  return modelTableSorter.sortRows(source, (model, key) => model[key]);
}

function getVisibleSortedModels() {
  return getSortedModels(getFilteredModels(MODELS));
}

function getFilteredModels(source) {
  if (!modelFilterText) return source;
  const query = modelFilterText.toLowerCase().trim();
  return source.filter((model) => modelMatchesSearch(model, query));
}

function modelMatchesSearch(model, query) {
  if (!query) return true;
  const searchable = [
    model.modelId,
    model.releaseDate,
    model.aaIndex,
    model.contextWindow,
    model.parameterCount,
  ].map((value) => (value == null ? "" : String(value)).toLowerCase());
  return searchable.some((part) => part.includes(query));
}

function setAllModelsSelected(isSelected) {
  const visibleSet = new Set(getFilteredModels(MODELS));
  applyModelSelection((model) => (visibleSet.has(model) ? isSelected : model.selected));
}

function selectTopModels(key, limit) {
  const selectedModels = new Set(
    getFilteredModels(MODELS)
      .filter((model) => !isMissing(model[key]))
      .sort((left, right) => (
        compareValues(right[key], left[key])
        || compareValues(left.modelId, right.modelId)
      ))
      .slice(0, limit),
  );
  applyModelSelection((model) => selectedModels.has(model));
}

function invertModelSelection() {
  const visibleSet = new Set(getFilteredModels(MODELS));
  applyModelSelection((model) => (visibleSet.has(model) ? !model.selected : model.selected));
}

function applyModelSelection(shouldSelect) {
  MODELS.forEach((model, index) => { model.selected = shouldSelect(model, index); });
  renderTable();
  updateSelectionCount();
}

function updateSelectionCount() {
  const count = MODELS.filter((model) => model.selected).length;
  const hasModels = MODELS.length > 0;
  if (hasModels) {
    setStatus(`Selected ${count} model${count === 1 ? "" : "s"}`);
  }
  notifySelectionChanged();
}

function notifySelectionChanged() {
  document.dispatchEvent(new CustomEvent("models:selection-changed", {
    detail: {
      count: MODELS.filter((model) => model.selected).length,
      hasModels: MODELS.length > 0,
      modelsLoading,
    },
  }));
}

function formatBenchmarkResultStatus(result, totalRuns) {
  const progress = `${result.runs.length}/${totalRuns}`;
  const activeRun = /^run (\d+\/\d+)$/i.exec(result.status);
  if (activeRun) return `Running ${activeRun[1]}`;
  switch (result.status) {
    case "queued": return "Queued";
    case "warming": return "Warming up";
    case "complete": return "Completed";
    case "partial": return `Partial ${progress}`;
    case "cancelled": return `Cancelled ${progress}`;
    case "error": return "Error";
    default: return result.status;
  }
}

function buildBenchmarkRequestBody(modelId, config, includeUsage = true, provider = null) {
  // OpenAI newer endpoints reject the legacy `max_tokens` field; vLLM and most
  // OpenAI-compatible servers accept it. Pick the field name by provider so
  // the request body works against either family.
  const outputLimitField = provider === "openai" ? "max_completion_tokens" : "max_tokens";
  const body = {
    model: modelId,
    messages: buildBenchmarkMessages(config.prompt),
    stream: true,
    top_p: 1,
    temperature: config.temperature,
    min_tokens: config.minTokens,
    [outputLimitField]: config.maxTokens,
  };
  if (includeUsage) body.stream_options = { include_usage: true };
  if (config.disableThinking) {
    body.chat_template_kwargs = { enable_thinking: false };
  }
  return stripBlankFields(body);
}

function buildBenchmarkMessages(prompt) {
  return [{ role: "user", content: prompt }];
}

function exportModelsCsv() {
  const exportColumns = getVisibleColumnDefinitions(
    columns,
    visibleModelColumns,
    ["selected"],
  );
  const header = exportColumns.map((column) => column.label);
  const rows = getSortedModels().map((model) => (
    exportColumns.map((column) => model[column.key])
  ));
  downloadFile(
    `llm-models-${fileTimestamp()}.csv`,
    [header, ...rows].map(toCsvRow).join("\n"),
    "text/csv",
  );
}

function exportModelsJson() {
  const exportColumns = getVisibleColumnDefinitions(
    columns,
    visibleModelColumns,
    ["selected"],
  );
  const exportedModels = getSortedModels().map((model) => Object.fromEntries(
    exportColumns.map((column) => [column.key, model[column.key]]),
  ));
  const payload = {
    exportedAt: new Date().toISOString(),
    selectedColumns: exportColumns.map((column) => column.key),
    endpoint: buildModelsUrl(endpointInput.value, providerSelect.value),
    sort: modelTableSorter.state,
    modelCount: exportedModels.length,
    models: exportedModels,
  };
  downloadFile(
    `llm-models-${fileTimestamp()}.json`,
    JSON.stringify(payload, null, 2),
    "application/json",
  );
}

function onModelColumnVisibilityChange(visibleColumns) {
  if (modelTableSorter.state.key !== "selected"
      && !visibleColumns.has(modelTableSorter.state.key)) {
    modelTableSorter.reset({ key: [...visibleColumns][0], direction: "ascending" });
  }
  saveVisibleColumnSet(modelColumnPreferenceKey, visibleModelColumns);
  renderTable();
}

function showAllModelColumns() {
  visibleModelColumns.clear();
  modelDataColumns.forEach((column) => visibleModelColumns.add(column.key));
  saveVisibleColumnSet(modelColumnPreferenceKey, visibleModelColumns);
  syncColumnPicker(modelColumnOptions, visibleModelColumns);
  renderTable();
}

function formatValue(column, value) {
  if (isMissing(value)) return "-";
  if (column === "contextWindow") return formatTokenCount(value);
  if (column === "parameterCount") return formatParameterCount(value);
  if (["inputPrice", "cachedInputPrice", "cacheWritePrice", "outputPrice", "blendedPrice"].includes(column)) {
    return formatPrice(value);
  }
  return String(value);
}

function formatTokenCount(value) {
  if (value >= 1024 * 1024) return `${formatCompactNumber(value / (1024 * 1024))} M`;
  if (value >= 1024) return `${formatCompactNumber(value / 1024)} K`;
  return Math.round(value).toLocaleString();
}

function formatParameterCount(value) {
  if (value >= 1_000_000_000) return `${formatCompactNumber(value / 1_000_000_000)} B`;
  if (value >= 1_000_000) return `${formatCompactNumber(value / 1_000_000)} M`;
  return Math.round(value).toLocaleString();
}

function formatCompactNumber(value) {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);
}

function formatPrice(value) {
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  }).format(value);
}

function setLoading(isLoading) {
  modelsLoading = isLoading;
  loadButton.disabled = isLoading;
  loadButton.firstElementChild.textContent = isLoading ? "Loading…" : "Load models";
  loadButton.setAttribute("aria-busy", String(isLoading));
  connectionControls.forEach((control) => { control.disabled = isLoading; });
  updateModelSelectionButtons();
  tableBody.querySelectorAll(".model-select").forEach((checkbox) => { checkbox.disabled = isLoading; });
  notifySelectionChanged();
}

function setStatus(message, isError = false) {
  status.textContent = message;
  status.classList.toggle("error", isError);
}

// === Speed Test 1 benchmark (form, results table, throughput graphs) ===


const speedForm = document.querySelector("#speed-form");
const speedRunsInput = document.querySelector("#speed-runs");
const speedMaxTokensInput = document.querySelector("#speed-max-tokens");
const speedMinTokensInput = document.querySelector("#speed-min-tokens");
const speedTemperatureInput = document.querySelector("#speed-temperature");
const speedConcurrencyInput = document.querySelector("#speed-concurrency");
const speedTimeoutInput = document.querySelector("#speed-timeout");
const speedPromptInput = document.querySelector("#speed-prompt");
const speedLogConsoleInput = document.querySelector("#speed-log-console");
const speedDisableThinkingInput = document.querySelector("#speed-disable-thinking");
const speedRequireServerTokensInput = document.querySelector("#speed-require-server-tokens");

function applySpeedProviderDefaults(provider) {
  const defaults = resolveTestRequestDefaults("speed", provider);
  if ("temperature" in defaults) {
    speedTemperatureInput.value = defaults.temperature == null ? "" : String(defaults.temperature);
  }
  if ("minTokens" in defaults) {
    speedMinTokensInput.value = defaults.minTokens == null ? "" : String(defaults.minTokens);
  }
  if ("maxTokens" in defaults) {
    speedMaxTokensInput.value = defaults.maxTokens == null ? "" : String(defaults.maxTokens);
  }
  if ("disableThinking" in defaults) {
    speedDisableThinkingInput.checked = Boolean(defaults.disableThinking);
  }
  renderSpeedRequestTemplate();
}
registerProviderDefaultsApplier(applySpeedProviderDefaults);

const speedConfigInputs = [...speedForm.querySelectorAll("input, textarea")];
const speedRunButton = document.querySelector("#speed-run-button");
const speedCancelButton = document.querySelector("#speed-cancel-button");
const speedStatus = document.querySelector("#speed-status");
const speedResults = document.querySelector("#speed-results");
const speedGraphs = document.querySelector("#speed-graphs");
const speedBody = document.querySelector("#speed-body");
const speedUsageNote = document.querySelector("#speed-usage-note");
const speedSummaryTime = document.querySelector("#speed-summary-time");
const speedSummaryTotalTokens = document.querySelector("#speed-summary-total-tokens");
const speedSummaryCost = document.querySelector("#speed-summary-cost");
const speedColumnOptions = document.querySelector("#speed-column-options");
const showAllSpeedColumnsButton = document.querySelector("#show-all-speed-columns");
const exportSpeedCsvButton = document.querySelector("#export-speed-csv");
const exportSpeedJsonButton = document.querySelector("#export-speed-json");
const speedTemplateCode = document.querySelector("#speed-request-template-code");
const speedSampleRequestNote = document.querySelector("#speed-sample-request-note");
const speedSampleRequestCode = document.querySelector("#speed-sample-request-code");
const speedSampleResponseNote = document.querySelector("#speed-sample-response-note");
const speedSampleResponseCode = document.querySelector("#speed-sample-response-code");
const speedSampleOutputNote = document.querySelector("#speed-sample-output-note");
const speedSampleOutputCode = document.querySelector("#speed-sample-output-code");

const speedColumns = [
  { key: "modelId", label: "Model" },
  { key: "status", label: "Status" },
  { key: "ttftMedian", label: "TTFT median" },
  { key: "ttftP95", label: "TTFT p95" },
  { key: "tpsMin", label: "Tok/s min" },
  { key: "tpsMedian", label: "Tok/s median" },
  { key: "tpsMax", label: "Tok/s max" },
  { key: "e2eMedian", label: "E2E median" },
  { key: "e2eP95", label: "E2E p95" },
  { key: "totalTestTimeMs", label: "Test time" },
  { key: "totalTokens", label: "Tokens" },
  { key: "cost", label: "Cost" },
];
const speedColumnPreferenceKey = "zebrabench:speed-columns:v4";
const defaultSpeedColumns = [
  "modelId",
  "status",
  "ttftMedian",
  "tpsMin",
  "tpsMedian",
  "tpsMax",
  "e2eP95",
  "cost",
];
let speedRun = null;
let speedAbortController = null;
let speedStartedAtMs = null;
let speedStopClock = null;
let speedSampleCapturePending = false;

const speedTable = createBenchmarkTable({
  columns: speedColumns,
  columnAttr: "speedColumn",
  preferenceKey: speedColumnPreferenceKey,
  defaultColumns: defaultSpeedColumns,
  initialSortKey: "tpsMedian",
  initialSortDirection: "descending",
  pickerContainer: speedColumnOptions,
  showAllButton: showAllSpeedColumnsButton,
  onSort: renderSpeedResults,
});

speedCancelButton.addEventListener("click", () => speedAbortController?.abort());
exportSpeedCsvButton.addEventListener("click", exportSpeedCsv);
exportSpeedJsonButton.addEventListener("click", exportSpeedJson);
document.addEventListener("models:selection-changed", updateSpeedRunButtonState);
document.addEventListener("models:selection-changed", () => {
  if (speedAbortController == null) renderSpeedResults();
});
[speedPromptInput, speedMaxTokensInput, speedMinTokensInput, speedTemperatureInput].forEach((input) => {
  input.addEventListener("input", renderSpeedRequestTemplate);
});
speedDisableThinkingInput.addEventListener("change", renderSpeedRequestTemplate);
providerSelect.addEventListener("change", renderSpeedRequestTemplate);
endpointInput.addEventListener("input", renderSpeedRequestTemplate);

speedForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (typeof thinkingAbortController !== "undefined" && thinkingAbortController != null) {
    setSpeedStatus("Thinking Test 1 is already running.", true);
    return;
  }
  if (isCacheBenchmarkRunningSafely()) {
    setSpeedStatus("Cache Test is already running.", true);
    return;
  }
  const selectedModels = MODELS.filter((model) => model.selected);
  if (selectedModels.length === 0) {
    setSpeedStatus("Select at least one model to run.", true);
    return;
  }

  const config = {
    runs: clampInteger(speedRunsInput.value, 1, 20),
    maxTokens: parseOptionalClampedNumber(speedMaxTokensInput.value, 32, 4096, { integer: true }),
    minTokens: parseOptionalClampedNumber(speedMinTokensInput.value, 0, 4096, { integer: true }),
    temperature: parseOptionalClampedNumber(speedTemperatureInput.value, 0, 2),
    concurrency: clampInteger(speedConcurrencyInput.value, 1, 12),
    timeoutMs: clampInteger(speedTimeoutInput.value, 10, 600) * 1000,
    prompt: speedPromptInput.value.trim(),
    logToConsole: speedLogConsoleInput.checked,
    disableThinking: speedDisableThinkingInput.checked,
    requireServerTokenCounts: speedRequireServerTokensInput.checked,
  };
  const connection = {
    provider: providerSelect.value,
    endpoint: endpointInput.value,
    apiKey: apiKeyInput.value.trim(),
  };
  if (!config.prompt) {
    setSpeedStatus("Enter a benchmark prompt.", true);
    return;
  }
  if (config.maxTokens != null && config.minTokens != null && config.minTokens > config.maxTokens) {
    setSpeedStatus("Min output tokens cannot exceed max output tokens.", true);
    return;
  }

  speedTable.reset({ key: "tpsMedian", direction: "descending" });
  speedAbortController = new AbortController();
  speedStartedAtMs = performance.now();
  const runSeed = crypto.getRandomValues(new Uint32Array(1))[0];
  speedRun = createBenchmarkRun({
    selectedModels,
    connection,
    config,
    runSeed,
    methodology: {
      temperature: config.temperature,
      topP: 1,
      ttft: "request dispatch to first non-empty content or reasoning delta",
      tokensPerSecond: "completion tokens / seconds from first generated delta to stream end",
      throughputChart: "one average tokens/second bar per measured run; a p50 reference line summarizes completed runs",
      endToEndLatency: "request dispatch to response stream close",
      percentile: "nearest rank",
    },
  });
  exportSpeedCsvButton.disabled = false;
  exportSpeedJsonButton.disabled = false;
  const scheduledResults = shuffleWithSeed([...speedRun.results], runSeed);
  speedRun.executionOrder = scheduledResults.map((result) => result.modelId);
  setSpeedRunning(true);
  speedResults.hidden = false;
  renderBenchmarkSafely(renderSpeedResults, "Speed Test 1 initial state");
  renderBenchmarkSafely(renderSpeedMethodologySample, "Speed Test 1 sample exchange reset");
  scrollToBenchmarkResults(speedResults);
  setSpeedStatus(`Running ${selectedModels.length} models with up to ${Math.min(config.concurrency, selectedModels.length)} in parallel… Scroll below to see per-run throughput.`);

  let orchestrationFailed = false;
  try {
    await runWithConcurrency(
      scheduledResults,
      config.concurrency,
      (result) => benchmarkSpeedModel(result, config, speedAbortController.signal, connection),
    );
    const completed = speedRun.results.filter((result) => result.runs.length > 0).length;
    const failed = speedRun.results.filter((result) => result.status === "error").length;
    const partial = speedRun.results.filter((result) => result.status === "partial").length;
    setSpeedStatus(
      speedAbortController.signal.aborted
        ? `Cancelled. Preserved results for ${completed} completed model${completed === 1 ? "" : "s"}.`
        : `Finished ${completed} model${completed === 1 ? "" : "s"}${partial ? `; ${partial} had failed runs` : ""}${failed ? `; ${failed} failed` : ""}.`,
      failed > 0 && completed === 0,
    );
  } catch (error) {
    orchestrationFailed = true;
    console.error(`[${APP_NAME}] Speed Test 1 orchestration failed.`, error);
    setSpeedStatus(error.message || "Speed Test 1 stopped unexpectedly.", true);
  } finally {
    const wasAborted = speedAbortController?.signal.aborted ?? false;
    speedRun.status = deriveBenchmarkRunStatus(speedRun.results, {
      wasAborted,
      orchestrationFailed,
    });
    speedRun.finishedAt = new Date().toISOString();
    speedRun.totalTestTimeMs = performance.now() - speedStartedAtMs;
    speedRun.usage = summarizeRunUsage(speedRun.results);
    speedAbortController = null;
    speedStartedAtMs = null;
    setSpeedRunning(false);
    renderBenchmarkSafely(renderSpeedResults, "Speed Test 1 final state");
  }
});

function updateSpeedRunButtonState() {
  speedRunButton.disabled = !MODELS?.some((model) => model.selected)
    || modelsLoading
    || speedAbortController != null
    || (typeof thinkingAbortController !== "undefined" && thinkingAbortController != null)
    || isDecodeBenchmarkRunningSafely()
    || isCacheBenchmarkRunningSafely()
    || isContextBenchmarkRunningSafely();
}

function setSpeedRunning(isRunning) {
  speedRunButton.disabled = isRunning
    || (typeof thinkingAbortController !== "undefined" && thinkingAbortController != null)
    || !MODELS?.some((model) => model.selected)
    || modelsLoading;
  speedRunButton.firstElementChild.textContent = isRunning ? "Running…" : "Run selected";
  speedRunButton.setAttribute("aria-busy", String(isRunning));
  speedCancelButton.hidden = !isRunning;
  speedConfigInputs.forEach((control) => { control.disabled = isRunning; });
  loadButton.disabled = isRunning;
  connectionControls.forEach((control) => { control.disabled = isRunning; });
  updateModelSelectionButtons(isRunning);
  document.querySelectorAll("#models-body .model-select").forEach((checkbox) => { checkbox.disabled = isRunning; });
  if (typeof thinkingRunButton !== "undefined") {
    thinkingRunButton.disabled = isRunning
      || thinkingAbortController != null
      || !MODELS.some((model) => model.selected)
      || modelsLoading;
  }
  if (typeof decodeRunButton !== "undefined") {
    decodeRunButton.disabled = isRunning
      || decodeAbortController != null
      || !MODELS.some((model) => model.selected)
      || modelsLoading;
  }
  // Cross-lock the Cache Test run button.
  if (typeof cacheRunButton !== "undefined") {
    cacheRunButton.disabled = isRunning
      || (typeof cacheAbortController !== "undefined" && cacheAbortController != null)
      || !MODELS.some((model) => model.selected)
      || modelsLoading;
  }
  // Lock or release the long-context tests' run buttons (needle + prefill).
  if (typeof updateContextRunButtons === "function") updateContextRunButtons(isRunning);
  if (isRunning) startSpeedClock(); else stopSpeedClock();
}

function setSpeedStatus(message, isError = false) {
  speedStatus.textContent = message;
  speedStatus.classList.toggle("error", isError);
}

async function benchmarkSpeedModel(result, config, signal, connection) {
  await runBenchmarkSequence(
    result,
    config,
    signal,
    ({ runIndex, label, includeUsage }) => runSpeedCompletion(
      result.modelId,
      config,
      signal,
      includeUsage,
      label,
      connection,
    ),
    renderSpeedResults,
  );
}

async function runSpeedCompletion(modelId, config, outerSignal, includeUsage, runLabel, connection) {
  const captureExchange = runLabel.startsWith("run-")
    && speedRun != null
    && speedRun.sampleExchange == null
    && !speedSampleCapturePending;
  if (captureExchange) speedSampleCapturePending = true;
  let stream;
  try {
    stream = await runStreamingChatCompletion({
      modelId,
      config,
      outerSignal,
      runLabel,
      connection,
      body: buildBenchmarkRequestBody(modelId, config, includeUsage, connection.provider),
      logName: "Speed Test 1",
      captureExchange,
    });
  } catch (error) {
    if (captureExchange) speedSampleCapturePending = false;
    throw error;
  }
  if (captureExchange && speedRun && !speedRun.sampleExchange) {
    speedRun.sampleExchange = {
      modelId,
      runLabel,
      capturedAt: new Date().toISOString(),
      request: stream.request,
      response: stream.response,
      consolidatedOutput: stream.consolidatedOutput,
    };
    speedSampleCapturePending = false;
    renderBenchmarkSafely(renderSpeedMethodologySample, "Speed Test 1 sample exchange");
  }
  if (captureExchange) speedSampleCapturePending = false;

  const { reasoningTokens, visibleOutputTokens: answerTokens } = splitCompletionTokens(
    stream.measurement.completionTokens,
    stream.reasoningText.length,
    stream.outputText.length,
  );
  const measurement = {
    ...stream.measurement,
    reasoningTokens,
    answerTokens,
  };
  if (reasoningTokens > 0) {
    console.warn(
      `[Speed Test 1] ${modelId} · ${runLabel} emitted reasoning content (~${reasoningTokens} tokens); tok/s and TTFT include it.`,
    );
  }

  logBenchmarkEvent(config, "Speed Test 1", "completion summary", {
    model: modelId,
    run: runLabel,
    measurement,
  });
  return measurement;
}

function renderSpeedResults() {
  if (!speedRun) {
    renderSpeedTable(null);
    renderSpeedGraphs();
    return;
  }
  const runUsage = summarizeRunUsage(speedRun.results);
  const elapsedMs = speedRun.totalTestTimeMs
    ?? (speedStartedAtMs === null ? null : performance.now() - speedStartedAtMs);
  speedSummaryTime.textContent = formatDuration(elapsedMs);
  speedSummaryTotalTokens.textContent = formatInteger(runUsage.totalTokens);
  speedSummaryCost.textContent = runUsage.requestCount === 0
    ? "-"
    : runUsage.pricedUsageCount === 0
      ? "Unpriced"
      : `${formatCost(runUsage.cost)}${runUsage.hasUnpriced ? " + unpriced" : ""}`;
  speedSummaryCost.title = runUsage.hasUnpriced
    ? "Some selected models have no pricing metadata; their usage is excluded from this cost total."
    : "Warm-up and measured requests are included.";

  renderSpeedTable(runUsage);
  renderSpeedGraphs();
}

function renderSpeedTable(runUsage) {
  // Before a run, preview one Queued row per selected model (site-wide
  // default behaviour) instead of an empty table.
  const sortedResults = speedTable.sortRows(
    speedRun ? speedRun.results : previewBenchmarkResults(),
    getSpeedSortValue,
  );
  const thead = document.createElement("thead");
  speedTable.renderHeaders(thead);

  const tbody = document.createElement("tbody");
  sortedResults.forEach((result) => {
    const summary = summarizeRuns(result.runs);
    const usage = summarizeBenchmarkUsage(result);
    const statusClass = result.status === "complete"
      ? "complete"
      : result.status === "partial" ? "partial"
      : result.status === "error" ? "error" : result.status === "queued" ? "" : "running";
    const liveTestTimeMs = result.totalTestTimeMs ?? getLiveElapsedMs(result);
    const values = [
      result.modelId,
      formatBenchmarkResultStatus(result, speedRun?.config.runs ?? 0),
      formatMilliseconds(summary.ttftMedian),
      formatMilliseconds(summary.ttftP95),
      formatRate(summary.tpsMin),
      formatRate(summary.tpsMedian),
      formatRate(summary.tpsMax),
      formatMilliseconds(summary.e2eMedian),
      formatMilliseconds(summary.e2eP95),
      formatDuration(liveTestTimeMs),
      formatTokenUsageBreakdown(usage),
      usage.requestCount === 0 ? "-" : usage.cost === null ? "Unpriced" : formatCost(usage.cost),
    ];
    const row = document.createElement("tr");
    row.dataset.modelId = result.modelId;
    values.forEach((value, index) => {
      const td = document.createElement("td");
      td.dataset.speedColumn = speedColumns[index].key;
      td.hidden = !speedTable.isVisible(speedColumns[index].key);
      speedTable.markCell(td, speedColumns[index].key);
      if (index === 1) {
        renderBenchmarkStatusCell(td, value, statusClass, result);
      } else {
        td.textContent = value;
      }
      row.append(td);
    });
    tbody.append(row);
  });

  speedBody.replaceChildren();
  const table = document.createElement("table");
  table.className = "speed-table";
  table.append(thead, tbody);
  speedBody.append(table);

  if (!runUsage) return;
  const notes = [
    "Each model has one chart with one tok/s bar per measured run; a dashed p50 line summarizes the completed run values.",
    "Usage and cost include the warm-up plus successful measured requests.",
  ];
  if (runUsage.hasEstimated) notes.push("* Some token counts are estimated because the endpoint omitted streaming usage.");
  if (runUsage.hasUnpriced) notes.push("Some models lack pricing metadata and are excluded from the displayed cost subtotal.");
  const reasoningRunCount = sortedResults.reduce(
    (count, result) => count + result.runs.filter((run) => run.reasoningTokens > 0).length,
    0,
  );
  if (reasoningRunCount > 0) {
    notes.push(`Reasoning content was detected in ${reasoningRunCount} measured run${reasoningRunCount === 1 ? "" : "s"}; tok/s and TTFT include those thinking tokens.`);
  }
  speedUsageNote.textContent = notes.join(" ");
}

function getSpeedSortValue(result, key) {
  const summary = summarizeRuns(result.runs);
  const usage = summarizeBenchmarkUsage(result);
  const values = {
    modelId: result.modelId,
    status: result.status,
    ttftMedian: summary.ttftMedian,
    ttftP95: summary.ttftP95,
    tpsMin: summary.tpsMin,
    tpsMedian: summary.tpsMedian,
    tpsMax: summary.tpsMax,
    e2eMedian: summary.e2eMedian,
    e2eP95: summary.e2eP95,
    totalTestTimeMs: result.totalTestTimeMs ?? getLiveElapsedMs(result),
    totalTokens: usage.requestCount > 0 ? usage.totalTokens : null,
    cost: usage.cost,
  };
  return values[key];
}

function renderSpeedRequestTemplate() {
  const previewConfig = {
    prompt: speedPromptInput.value.trim(),
    maxTokens: parseOptionalClampedNumber(speedMaxTokensInput.value, 32, 4096, { integer: true }),
    minTokens: parseOptionalClampedNumber(speedMinTokensInput.value, 0, 4096, { integer: true }),
    temperature: parseOptionalClampedNumber(speedTemperatureInput.value, 0, 2),
    disableThinking: speedDisableThinkingInput.checked,
  };
  const endpointValue = endpointInput.value.trim() || "https://api.example.com/v1";
  let requestUrl;
  try {
    requestUrl = buildChatCompletionsUrl(endpointValue);
  } catch (error) {
    console.warn(`[${APP_NAME}] Speed Test 1 request preview failed.`, error);
    speedTemplateCode.textContent = "Enter a valid API endpoint to preview the benchmark request.";
    return;
  }
  const body = buildBenchmarkRequestBody(
    "<selected-model>",
    previewConfig,
    true,
    providerSelect.value,
  );
  speedTemplateCode.textContent = formatBenchmarkRequest(requestUrl, body);
}

function renderSpeedMethodologySample() {
  const sample = speedRun?.sampleExchange;
  if (!sample) {
    speedSampleRequestNote.textContent = "No measured run has been captured yet.";
    speedSampleResponseNote.textContent = "Run the test to capture an actual request and its complete streamed response.";
    speedSampleOutputNote.textContent = "Run the test to assemble the generated output from an actual measured run.";
    speedSampleRequestCode.textContent = "Run a test to capture an actual measured request.";
    speedSampleResponseCode.textContent = "Run a test to capture its actual streamed response.";
    speedSampleOutputCode.textContent = "Run a test to capture its consolidated output.";
    return;
  }
  const source = `${sample.modelId} · ${sample.runLabel}`;
  speedSampleRequestNote.textContent = `Actual request captured from ${source}. The API key is redacted.`;
  speedSampleResponseNote.textContent = `Actual response captured from ${source}. Chunk labels show the decoded network reads.`;
  speedSampleOutputNote.textContent = `Actual generated deltas from ${source}, consolidated in arrival order.`;
  speedSampleRequestCode.textContent = sample.request;
  speedSampleResponseCode.textContent = sample.response;
  speedSampleOutputCode.textContent = sample.consolidatedOutput;
}

function exportSpeedCsv() {
  if (!speedRun) return;
  exportBenchmarkCsvFile({
    filenamePrefix: "llm-speed-test",
    columns: speedTable.getVisibleDefinitions(),
    results: speedTable.sortRows(speedRun.results, getSpeedSortValue),
    getValue: getSpeedSortValue,
    getTotal: getSpeedTotalValue,
  });
}

function exportSpeedJson() {
  if (!speedRun) return;
  exportBenchmarkJsonFile({
    filenamePrefix: "llm-speed-test",
    columns: speedTable.getVisibleDefinitions(),
    results: speedTable.sortRows(speedRun.results, getSpeedSortValue),
    getValue: getSpeedSortValue,
    getTotal: getSpeedTotalValue,
    metadata: {
      config: speedRun.config,
      methodology: speedRun.methodology,
      runSeed: speedRun.runSeed,
      executionOrder: speedRun.executionOrder,
    },
  });
}

function getSpeedTotalValue(key) {
  const usage = summarizeRunUsage(speedRun.results);
  const values = {
    modelId: "TOTAL RUN",
    status: speedRun.status,
    ttftMedian: null,
    ttftP95: null,
    tpsMin: null,
    tpsMedian: null,
    tpsMax: null,
    e2eMedian: null,
    e2eP95: null,
    totalTestTimeMs: speedRun.totalTestTimeMs,
    totalTokens: usage.totalTokens,
    cost: usage.hasUnpriced ? null : usage.cost,
  };
  return values[key];
}

function renderSpeedGraphs() {
  speedGraphs.replaceChildren();
  const entries = speedRun
    ? speedRun.results.map((result) => ({
      modelId: result.modelId,
      runs: result.runs,
      status: result.status,
    }))
    : MODELS.filter((model) => model.selected).map((model) => ({
      modelId: model.modelId,
      runs: [],
      status: null,
    }));
  if (entries.length === 0) {
    const empty = document.createElement("p");
    empty.className = "table-hint";
    empty.textContent = "Select at least one model above to preview its throughput chart panel here.";
    speedGraphs.append(empty);
    return;
  }
  entries.forEach((entry) => {
    let panel = null;
    if (entry.runs.length > 0) {
      panel = buildSpeedGraphPanel(entry.modelId, entry.runs);
    }
    if (!panel) {
      panel = buildEmptySpeedGraphPanel(entry.modelId, entry.status);
    }
    speedGraphs.append(panel);
  });
}

function buildEmptySpeedGraphPanel(modelId, status = null) {
  const panel = document.createElement("div");
  panel.className = "speed-graph-panel speed-graph-panel-empty";
  const head = document.createElement("div");
  head.className = "speed-graph-head";
  const title = document.createElement("h4");
  title.textContent = modelId;
  const stat = document.createElement("span");
  const statusText = String(status ?? "");
  if (statusText === "error") stat.textContent = "error";
  else if (statusText === "cancelled") stat.textContent = "cancelled";
  else if (statusText === "partial") stat.textContent = "partial";
  else if (statusText === "warming") stat.textContent = "warming up";
  else if (/^run /.test(statusText)) stat.textContent = "running";
  else stat.textContent = "waiting for run data";
  head.append(title, stat);
  const placeholder = document.createElement("div");
  placeholder.className = "speed-graph-empty";
  if (statusText === "error") {
    placeholder.textContent = "This model failed; its throughput chart is unavailable.";
  } else if (statusText === "cancelled") {
    placeholder.textContent = "Run cancelled; chart unavailable.";
  } else if (statusText === "partial") {
    placeholder.textContent = "Some runs failed; chart appears once at least one measured run completes.";
  } else if (statusText === "warming" || /^run /.test(statusText)) {
    placeholder.textContent = "Measuring throughput…";
  } else {
    placeholder.textContent = "Throughput chart appears here once this model completes a measured run.";
  }
  panel.append(head, placeholder);
  return panel;
}

function buildSpeedGraphPanel(modelId, runs) {
  const summary = summarizeRuns(runs);
  const series = buildRunThroughputSeries(runs);
  if (series.length === 0) return null;
  const reasoningRuns = new Set(
    runs
      .filter((run) => Number.isFinite(run.index) && run.reasoningTokens > 0)
      .map((run) => run.index),
  );

  const panel = document.createElement("div");
  panel.className = "speed-graph-panel";
  const head = document.createElement("div");
  head.className = "speed-graph-head";
  const title = document.createElement("h4");
  title.textContent = modelId;
  const stat = document.createElement("span");
  stat.textContent = `p50 ${summary.tpsMedian.toFixed(1)} tok/s · ${series.length} run${series.length === 1 ? "" : "s"}`;
  head.append(title, stat);

  panel.append(head, buildThroughputChart(modelId, series, summary, reasoningRuns));
  return panel;
}

function buildThroughputChart(modelId, series, summary, reasoningRuns = new Set()) {
  const wrap = document.createElement("div");
  wrap.className = "speed-throughput-chart";

  const legend = document.createElement("div");
  legend.className = "speed-chart-legend";
  const legendItems = [
    ["run tok/s", null, "throughput"],
    ["tok/sec median", summary.tpsMedian, "p50"],
  ];
  if (reasoningRuns.size > 0) legendItems.push(["includes reasoning", null, "reasoning"]);
  legendItems.forEach(([label, value, className]) => {
    const item = document.createElement("span");
    item.className = `speed-chart-legend-item ${className}`;
    item.textContent = value === null ? label : `${label} ${value.toFixed(1)} tok/s`;
    legend.append(item);
  });
  wrap.append(legend);

  const tooltip = document.createElement("div");
  tooltip.className = "speed-tooltip";
  tooltip.hidden = true;
  wrap.append(tooltip);

  const width = 720;
  const height = 250;
  const padLeft = 46;
  const padRight = 16;
  const padTop = 18;
  const padBottom = 30;
  const innerWidth = width - padLeft - padRight;
  const innerHeight = height - padTop - padBottom;
  const maxTps = Math.max(
    1,
    summary.tpsMedian,
    ...series.map((point) => point.tokensPerSecond),
  ) * 1.15;
  const toY = (v) => padTop + (1 - v / maxTps) * innerHeight;
  const band = innerWidth / series.length;
  const barWidth = Math.min(38, band * 0.6);

  const grid = [];
  for (let i = 0; i <= 3; i += 1) {
    const y = padTop + (i / 3) * innerHeight;
    const gridValue = Math.round(maxTps * (1 - i / 3));
    grid.push(`<line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${width - padRight}" y2="${y.toFixed(1)}" class="sp-grid"/>`);
    grid.push(`<text x="${padLeft - 5}" y="${(y + 3).toFixed(1)}" class="sp-tick" text-anchor="end">${gridValue}</text>`);
  }

  const bars = series.map((point, index) => {
    const x = padLeft + index * band + (band - barWidth) / 2;
    const y = toY(point.tokensPerSecond);
    const barHeight = padTop + innerHeight - y;
    const reasoningClass = reasoningRuns.has(point.runNumber) ? " sp-bar-reasoning" : "";
    return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${barHeight.toFixed(1)}" class="sp-bar sp-bar-throughput${reasoningClass}" data-label="tok/s" data-value="${point.tokensPerSecond.toFixed(1)}" data-run="${point.runNumber}"></rect>`;
  });

  const refLines = [["p50", summary.tpsMedian]].map(([label, value]) => {
    const lineY = toY(value);
    return `<line x1="${padLeft}" y1="${lineY.toFixed(1)}" x2="${width - padRight}" y2="${lineY.toFixed(1)}" class="sp-ref sp-ref-${label}"/>`;
  });

  const xLabels = series.map((point, index) => {
    const x = padLeft + index * band + band / 2;
    return `<text x="${x.toFixed(1)}" y="${height - padBottom + 17}" class="sp-tick" text-anchor="middle">${point.runNumber}</text>`;
  });

  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "speed-chart");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `Token throughput by run with a p50 reference line for ${modelId}`);
  svg.innerHTML = [
    ...grid,
    ...bars,
    ...refLines,
    ...xLabels,
    `<line x1="${padLeft}" y1="${padTop}" x2="${padLeft}" y2="${height - padBottom}" class="sp-axis"/>`,
    `<line x1="${padLeft}" y1="${height - padBottom}" x2="${width - padRight}" y2="${height - padBottom}" class="sp-axis"/>`,
    `<text x="${padLeft}" y="${padTop - 4}" class="sp-label">tok/s</text>`,
    `<text x="${width - padRight}" y="${height - 2}" class="sp-label" text-anchor="end">run #</text>`,
  ].join("");
  wrap.append(svg);

  svg.addEventListener("mouseover", (event) => {
    const bar = event.target.closest("rect.sp-bar");
    if (!bar) { tooltip.hidden = true; return; }
    const value = Number(bar.dataset.value);
    const formattedValue = Number.isInteger(value) ? value.toFixed(0) : value.toFixed(1);
    const reasoningNote = bar.classList.contains("sp-bar-reasoning") ? " · includes reasoning" : "";
    tooltip.textContent = `run ${bar.dataset.run}: ${formattedValue} tok/sec${reasoningNote}`;
    tooltip.hidden = false;
  });
  svg.addEventListener("mousemove", (event) => {
    if (tooltip.hidden) return;
    tooltip.style.left = `${event.clientX + 12}px`;
    tooltip.style.top = `${event.clientY + 12}px`;
  });
  svg.addEventListener("mouseout", () => { tooltip.hidden = true; });
  return wrap;
}

function resetSpeedResults() {
  speedRun = null;
  speedSampleCapturePending = false;
  speedSummaryTime.textContent = "-";
  speedSummaryTotalTokens.textContent = "-";
  speedSummaryCost.textContent = "-";
  speedSummaryCost.removeAttribute("title");
  speedUsageNote.textContent = "Results and per-model throughput graphs will appear here after a Speed Test 1 run.";
  exportSpeedCsvButton.disabled = true;
  exportSpeedJsonButton.disabled = true;
  speedResults.hidden = false;
  renderSpeedResults();
}

function startSpeedClock() {
  stopSpeedClock();
  speedStopClock = startThrottledClock(() => {
    if (speedRun?.status === "running") updateSpeedElapsedTimes();
  });
}

function updateSpeedElapsedTimes() {
  if (!speedRun) return;
  const elapsedMs = speedRun.totalTestTimeMs
    ?? (speedStartedAtMs === null ? null : performance.now() - speedStartedAtMs);
  speedSummaryTime.textContent = formatDuration(elapsedMs);
  const resultsByModel = new Map(speedRun.results.map((result) => [result.modelId, result]));
  speedBody.querySelectorAll("tr[data-model-id]").forEach((row) => {
    const result = resultsByModel.get(row.dataset.modelId);
    const cell = row.querySelector('[data-speed-column="totalTestTimeMs"]');
    if (result && cell) {
      cell.textContent = formatDuration(result.totalTestTimeMs ?? getLiveElapsedMs(result));
    }
  });
}

function stopSpeedClock() {
  if (speedStopClock) {
    speedStopClock();
    speedStopClock = null;
  }
}

resetSpeedResults();
renderSpeedMethodologySample();
applySpeedProviderDefaults(providerSelect.value);
updateSpeedRunButtonState();

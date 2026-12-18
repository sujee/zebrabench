# Dev Notes

## Architecture

Zero dependencies, no build step. All scripts live in `js/`; classic `<script defer>` files share global lexical scope, so load order matters:

1. `js/bench-utils.js` — shared pure + DOM helpers (streaming, tables, column picker, styled confirm dialog, long-context task generation, cache-test summaries, pre-run selected-model previews)
2. `js/presets.js` — pure provider configuration (endpoint presets consumed by the connection form)
3. `js/model-loader.js` — the model-loading pipeline (provider `/models` fetch plus the data/models-generic.json cross-reference) and the shared `MODELS` array every other script reads
4. `js/speed-test1.js`, `js/thinking-test1.js`, `js/decode-test1.js` — the three independent benchmarks
5. `js/context-bench.js` — the shared long-context engine (`createContextBenchmark`)
6. `js/needle-test1.js`, `js/prefill-test1.js` — thin configs that instantiate the engine
7. `js/cache-test1.js` — the Cache Test (prompt-cache effectiveness; short vs padded vs nonce-busted prompt)

The Needle Test sizes each document at a fill percent of the model's advertised context window and varies the needle position; the Prefill Test varies the input size with the needle pinned near the end. Needle Test models run strictly one at a time (uncontended prefill keeps TTFT comparable), and `showBenchmarkConfirm` (js/bench-utils.js) renders the styled pre-run dialog that totals planned requests, input tokens, and estimated input cost. Pure helpers live in `js/bench-utils.js` so they can be unit-tested without a DOM.

## Local testing

```bash
cd zebrabench
python3 -m http.server 8000
```

Then open [http://localhost:8000](http://localhost:8000).

Your API key is used only for the current browser session and is not saved. Requests are sent directly from your browser to the selected endpoint.

## Env

For local testings (with coding agents) `.env` file is used to read API keys

```
# example API keys
NEBIUS_API_KEY=xxxx
OPENAI_API_KEY=yyyy
```

## Test

```bash
node --test tests/*.test.js
```

## Model Info

Gathered from multiple sources  https://models.dev/, artificial analysis,  hugging face

Models meta data is in : [data/models-generic.json](data/models-generic.json), fetched and cross-referenced by `js/model-loader.js`

## Model Catalog Update

The catalogs in `data/` get their values from public sources. These values change: a provider changes a price, Artificial Analysis changes an index, a provider adds a model. `tools/catalog-check.js` compares the catalogs with cached copies of the sources and prints every value that differs or is missing. Without an option, the script does not change the catalogs. With `--write`, the script writes the values of the authorities into the catalogs.

### Sources

| Source | Role for the catalog | URL |
|---|---|---|
| models.dev | Authority for `name`, `type`, `model_release_date`, `context_window_K`, and the prices that an entry has. The catalog lists also use the models of each provider. | `https://models.dev/api.json` |
| Artificial Analysis | Authority for `AA_intelligence_index`, `AA_index_version`, and `aa_slug`. Cross-check for release date, context window, and parameter count. | `https://artificialanalysis.ai/leaderboards/models` |
| Artificial Analysis model list | The name and the slug of each Artificial Analysis model. | `https://artificialanalysis.ai/api/nav` |
| Hugging Face | `huggingface_url` and `param_count_B` of a new entry. | `https://huggingface.co/api/models/<repository>` |

Artificial Analysis retired its `api/v2/data/*` API on 2026-11-04. The V2 API needs a key. The tools read the public leaderboard page. This page embeds one row for each model variant (reasoning effort), thus no key is necessary.

The leaderboard does not list a deprecated model. The model list names each model, thus the script finds a deprecated model by its name. The script then reads the model page of that model.

### Fields of the AA index

Each catalog entry has these two fields:

| Field | Value | Example |
|---|---|---|
| `AA_intelligence_index` | An integer, or `null`. The value is the highest index of the model on Artificial Analysis, rounded to the nearest integer. The value is `null` when Artificial Analysis publishes no index for the model. | `32` |
| `AA_index_version` | The version of the Artificial Analysis index that gave the value, or `null`. An entry without an index has no version. | `"5.0.2"` |

`AA_intelligence_index` powers "Select top 5 intelligent". A model with a `null` index does not appear in that selection.

The page names the version of its index, for example "Artificial Analysis Intelligence Index v5.0.2". Artificial Analysis changes the index values when it changes the version. Thus each entry must have an index from the same version.

### Cache

`tools/catalog-sources.js` downloads each source one time and stores it in `workspace/cache/`. Git ignores the `workspace/` directory. Each worktree has its own cache.

- The script uses a cached copy for 168 hours (7 days). In this time, the cross-check makes no network request.
- After that time, the script sends the stored ETag with `If-None-Match`. A `304` response keeps the copy and downloads no data.
- `--refresh` asks the server immediately.
- When a download fails, the script uses the old copy and prints a warning. When no copy exists, the script stops with an error.
- `manifest.json` stores the URL, the ETag, the download time, and the SHA-256 hash of each copy.

```bash
node tools/catalog-sources.js             # download the sources or read the cache
node tools/catalog-sources.js --refresh   # ask the servers for changes
```

### Procedure

1. Run `node tools/catalog-check.js`.
2. Read the section "Findings". Each line shows one value of the catalog and the value of the source.
3. Read the list "Chat models that models.dev lists for `<provider>` and that no catalog entry has". Each line shows the Artificial Analysis index of the model.
4. Add each model that the provider offers and that you want in the catalog. Run `node tools/catalog-check.js --add <model id>`. See "Add a model".
5. Run `node tools/catalog-check.js --write`. The script writes the values of models.dev and of Artificial Analysis into the catalogs, and it lists each value that it changed.
6. Read the changes with `git diff`.
7. Change the other fields by hand. These fields are `vendor`, `huggingface_url`, and `param_count_B` of an entry that `--add` did not write. Check each value against the source that `AGENTS.md` names for that field ("Provider Model Catalogs").
8. Read the list "Catalog entries that models.dev does not list for `<provider>`". Check each model that you want to remove with the live loading test in `AGENTS.md`. models.dev is not the provider.
9. Run `node tools/catalog-check.js` again. The last line must show "Values that --write changes: 0". A finding that stays is a value that you must change by hand or a difference between the two sources.
10. Run the live loading test in `AGENTS.md` against each changed provider.
11. Run `node --test tests/*.test.js`.
12. Ask for approval before you commit. Write the index version and the snapshot time of the report in the commit message.

### Add a model

`node tools/catalog-check.js --add <model id>` adds one model of the coverage provider to the catalog of that provider. The model id is the id of the models.dev row, for example `Qwen/Qwen3.8-27B`.

The entry takes each value from the source that `AGENTS.md` names for the field:

| Field | Source |
|---|---|
| `name`, `type`, `model_release_date`, `context_window_K`, `model_id` | The models.dev row of the provider |
| `aa_slug`, `AA_intelligence_index`, `AA_index_version` | The Artificial Analysis model with that name |
| `huggingface_url`, `param_count_B` | The Hugging Face repository that the Artificial Analysis model page names |
| The four price fields, for the OpenAI catalog | The models.dev row of the provider |

The script puts the entry at its place in the catalog. The catalog is in the order of the release dates, newest first.

`model_id` is the id of the provider. When models.dev lists a model without the organization (for example `gpt-6.3-astra`), the catalog writes the id with the organization of the canonical id of models.dev (`openai/gpt-6.3-astra`).

The script stops with an error when models.dev has no row for the model at the provider. In that case, add the entry by hand.

When Artificial Analysis has no model with the exact name, the script adds the entry with no `aa_slug`, no index, and no version. It prints a warning. A match by the start of the name can be a different model, for example a "Healthcare" variant. The warning names the closest model. Set the slug, the index, and the version by hand after you check that it is the same model.

Hugging Face does not always give public data for the repository. In that case, the script prints a warning, and the entry has no `huggingface_url`. The value of `param_count_B` is then the parameter count of Artificial Analysis. It is `null` when Artificial Analysis has no count. Check the model page on Hugging Face. Then set the two values by hand.

Artificial Analysis finds the model of a models.dev row in this order:

1. The exact name.
2. The base name of the id, when that name is a slug.
3. The longest name that starts the name of the row.

The JSON output shows which rule gave the model (`match`). A model that the leaderboard does not list has the status "deprecated" on Artificial Analysis. The script marks it with "(deprecated)".

### Options

```bash
node tools/catalog-check.js                    # use the cached sources
node tools/catalog-check.js --refresh          # ask the servers for changes first
node tools/catalog-check.js --all              # also print the values that agree
node tools/catalog-check.js --json             # full report as JSON
node tools/catalog-check.js --write            # write the values of the authorities
node tools/catalog-check.js --add Qwen/Qwen3.8-27B  # add one model of the provider to its catalog
node tools/catalog-check.js --provider openai  # coverage lists and --add for another models.dev provider
node tools/catalog-check.js --max-age-hours 24 # use a copy for 24 hours, then ask the server
```

The exit status is 0 when the script ran. The exit status is 1 for an error, or when `--refresh` could not reach a server.

`--write` stops with an error in these two cases, and it does not change a file:

- The cached leaderboard page does not name the version of the Artificial Analysis index. Run with `--refresh`, then run `--write` again.
- A catalog file is not in the format that the script writes. The script writes a file only when it can reproduce the current text of the file exactly.

### Status of a finding

| Status | Meaning | Example |
|---|---|---|
| `differ` | The catalog value and the source value are not equal. | The catalog has index 45. Artificial Analysis has 32. |
| `missing-source` | The catalog has a value. The source has no value for the model. | The catalog has an index. Artificial Analysis publishes no index for this model. |
| `missing-catalog` | The source has a value. The catalog field is empty. | Artificial Analysis has the model. The catalog has no `aa_slug`. |
| `not-found` | The source does not list the model. | models.dev has no row for `IFM/K2-Horizon-375B-A23B`. |

A finding is a difference or a missing value. `--write` corrects each value that an authority gives. The other findings need a change by hand.

### Rules of the comparison

- **The authority row of models.dev.** One model has a row for each provider that offers it, and the rows can disagree. The shared catalog takes its values from the `nebius` row. The OpenAI catalog takes its values from the `openai` row. When that provider does not list the model, the script uses the `huggingface` row, which is the row of the model itself. The report shows the provider of each row.
- **Other providers.** A row of another provider (a reseller) is not an authority. When only other providers list the model, the entry keeps its values. The report shows these providers.
- **Exact id.** Inside a provider, a row with the catalog `model_id` wins over a row that only shares the canonical id of the model.
- **Comparison with the authority.** The script compares a value of models.dev exactly. A context window of `1024` against `1000` is a finding. `--write` changes a field only when the authority has a value for the field.
- **Name and type.** The script compares `name` with the name of the authority row. It compares `type` for a chat model only. An image, video, document, or audio input gives `image2text`. Each other text model gives `text2text`.
- **Artificial Analysis model.** The script tries four sources in this order. The first source is the slug `aa_slug` on the leaderboard. The second source is the model page of the slug (`https://artificialanalysis.ai/models/<slug>`). The third source is the name on the leaderboard. The fourth source is the model page of the slug that the model list gives for the name. The slug wins, because a name can also be the name of a different model. A name is a match only when exactly one model of the model list has that name. When Artificial Analysis changed the slug, the report shows the new slug, and `--write` writes it.
- **Index.** A model has one row for each reasoning effort. The script uses the highest index of these rows. The catalog stores an integer, so the script rounds this index to the nearest integer. The report also shows the exact value. `AA_index_version` gets the version that the leaderboard page names.
- **Cross-check with Artificial Analysis.** The script compares the context window and the parameter count inside a tolerance of 5%. One source writes 1,000,000 tokens where a different source writes 1,048,576.
- **Dates.** models.dev writes some dates as `YYYY-MM`. Such a date agrees with each full date of that month. `--write` writes a date only when models.dev has a full date. A leaderboard row has no release date. For a leaderboard model, the script takes the Artificial Analysis date from the model list. For a model page model, the script takes the date from the page. The catalog date and the Artificial Analysis date can differ. The report shows each difference.
- **Generic names.** A generic name is a model name without a date or a version suffix, for example "DeepSeek V4.1 Flash". A generic name refers to the latest snapshot of the model, as on Artificial Analysis. The slug of a generic entry stays the generic slug, for example `deepseek-v4-1-flash`. Artificial Analysis gives that slug to the latest snapshot. Do not change the slug of a generic entry to the slug of a dated release, for example `deepseek-v4-1-flash-0910`. A dated model id, for example `deepseek-ai/DeepSeek-V4.1-Flash-1017`, has the slug with the same date.
- **The date of a generic entry.** models.dev gives the date of the first release. When Artificial Analysis lists dated snapshots of the model and a date later than the date of models.dev, the entry refers to the latest snapshot. The date of the entry then follows Artificial Analysis. `--write` writes this date.
- **The order of the catalog.** `--write` and `--add` keep the catalog in the order of the release dates, newest first.
- **Prices.** The shared catalog has no price fields. The script compares and writes a price only when the entry defines that field and models.dev has a value.
- **Coverage.** The coverage lists use one models.dev provider. The default provider is `nebius`. The list of new models shows chat models only. It does not show embedding models and models that do not return text.

### Limits

- The leaderboard page is not an API. Artificial Analysis can change its format. When the script finds no model row in the page, it stops with an error.
- models.dev shows the models of a provider as models.dev knows them. Only the `/models` endpoint of the provider shows the models that the provider offers at this time.
- `--write` does not add a model and does not remove a model. It does not change `vendor`, `huggingface_url`, or `param_count_B`. `--add` adds one model. Neither option removes a model. Check `vendor` and `huggingface_url` on the model page of the model.

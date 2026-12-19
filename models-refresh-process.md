# Model Catalog Refresh Process

This file is the runbook for an agent that updates the model catalogs in
`data/`. The repository instructions in `AGENTS.md` name the authority of each
catalog field. The reference of the tool (options, finding statuses, matching
rules) is "Model Catalog Update" in `dev-notes.md`.

## When to run

- The user writes "update models" or "refresh models". That message means: run
  this procedure.
- Artificial Analysis publishes a new index version.
- models.dev changes a model, a price, a context window, or a release date.
- A provider adds a model.

## Scope

Two files change: `data/models-generic.json` (Nebius Token Factory and the
shared models) and `data/models-openai.json` (OpenAI models). Each file is a
JSON array in the order of the release dates, newest first.

| Field | Authority |
|---|---|
| `name`, `type`, `model_release_date`, `context_window_K`, the price fields | models.dev, from the row of the provider of the catalog (`nebius` or `openai`), then the `huggingface` row |
| `AA_intelligence_index`, `AA_index_version`, `aa_slug` | Artificial Analysis |
| `huggingface_url`, `param_count_B` | Hugging Face |

`tools/catalog-check.js` writes only the values of these authorities.
`vendor`, `huggingface_url`, and `param_count_B` change by hand.

## Procedure

Run each step from the worktree that holds the change. A linked worktree has
its own cache in `workspace/cache/`. Git ignores that directory.

1. **Confirm a clean start.**

   ```bash
   git status --short
   ```

   A catalog refresh is committed alone. Do not mix it with other work.

2. **Download the current sources.**

   ```bash
   node tools/catalog-sources.js --refresh
   ```

   The output gives the download time, the row count, and the hash of each
   source. Record the time. The next step shows the index version.

3. **Read the current catalog version.**

   ```bash
   grep -o '"AA_index_version": "[^"]*"' data/models-*.json | sort | uniq -c
   ```

   One version only. A second version is an error: the entries of the two
   versions are not comparable. The tool repairs this in step 7.

4. **Run the dry run.**

   ```bash
   node tools/catalog-check.js
   ```

   Read these parts of the report, in this order:

   - `Sources`: the fetch time and the Artificial Analysis index version.
   - `Result`: the count of entries that agree with the sources.
   - `Findings`: each value that differs from its source.
   - `Chat models that models.dev lists for <provider> and that no catalog entry has`.
   - `Catalog entries that models.dev does not list for <provider>`.
   - The last line: `Values that --write changes: <n> in <m> entries`, and
     the count for each field.

5. **Decide the scope of the change.** The last line names each field that
   the tool will change.

   - `AA_intelligence_index` and `AA_index_version` alone: this is an index
     update. Read "The index update" below.
   - Other fields: read each finding against its authority in `AGENTS.md`.
     A difference between two sources (a date, a context window, a parameter
     count) is not a planned change, because one source is a cross-check only.

6. **Add the missing models, when the user asked for them.** Run this command
   for each model that the coverage list names:

   ```bash
   node tools/catalog-check.js --add <models.dev id>
   ```

   The full behavior is in "Add a model" in `dev-notes.md`. A model that
   Artificial Analysis does not list by the exact name gets no `aa_slug` and
   no index. The tool prints a warning. Set those values by hand only after
   you confirm that the model is the same model.

7. **Write the values.**

   ```bash
   node tools/catalog-check.js --write
   ```

   The tool prints each value that it changed. It writes a file only when it
   can reproduce the current text of that file exactly. A failure here means
   that the file is not in the catalog format. Fix the format first.

8. **Read the diff.**

   ```bash
   git diff data/
   ```

   Check each entry that loses an index. Read the next section.

9. **Confirm each new `null` index.** Artificial Analysis publishes no index
   for some models. Before you accept a `null`, open the model page and read
   the Intelligence part:

   ```
   https://artificialanalysis.ai/models/<slug>
   ```

   The page shows `N/A` above `Artificial Analysis Intelligence Index` when
   the model has no index. A page that shows a number is a mismatch between
   the page and the tool. Stop and report it.

10. **Verify the result.**

    ```bash
    node tools/catalog-check.js
    ```

    The last line must show `Values that --write changes: 0 in 0 entries`. A
    finding that stays is a disagreement between the two sources, or a value
    that you must change by hand.

11. **Run the test suite.**

    ```bash
    node --test tests/*.test.js
    ```

    Two tests read the shipped catalogs and assert a value from them:
    `tests/model-loader.test.js` ("the shipped catalog resolves ..."). Update
    the asserted value when a value of a shipped catalog changes. Do not
    weaken the test to a count.

12. **Run the live loading test** in `AGENTS.md` against each changed
    provider. This test needs `.env`. A linked worktree has no `.env` file, so
    report the test as not run when the file is absent. Do not copy the file
    from another worktree.

13. **Report and ask for commit approval.** `AGENTS.md` forbids an automatic
    commit. The commit message carries the Artificial Analysis index version
    and the download time of each source.

    Report these values:

    - the index version, before and after
    - the count of entries with a changed index
    - the count of entries with a changed version
    - each entry that lost its index, with the reason (`N/A` on the model page,
      or a deprecated model)
    - the result of the test suite
    - the live loading test, or the reason that it did not run

## The index update

Artificial Analysis changes the scale of its index when it changes the
version. Thus each value changes, and each entry must carry the new version.
Never keep a value from the previous version. Never mix two versions in one
catalog.

A new value is often lower than the old value. That is expected: the new
version is a new scale, not a change of the model.

An entry can lose its index. This happens in two cases:

- Artificial Analysis did not evaluate the model under the new version. The
  model page shows `N/A`.
- Artificial Analysis no longer lists the model on the leaderboard. The page
  of a deprecated model shows `N/A`.

The catalog then has `null` in `AA_intelligence_index` and `null` in
`AA_index_version`. The selection "Select top 5 intelligent" uses only the
entries with an index.

An example of the version 5.1 update: 34 entries got a new index and a new
version, and 22 entries lost their index. All 22 model pages showed `N/A`.

## Pitfalls

- **A test can read the project cache.** `tests/catalog-cross-check.test.js`
  uses the project cache when a test does not pass `cacheDir`. A cached model
  page then answers for a fixture, and the test fails after a real refresh.
  A test that injects a fetch must also pass its own empty cache directory
  (`makeCache()`).
- **The two catalog tests protect shipped values.** A refresh that changes a
  value in a shipped catalog must change the asserted value in
  `tests/model-loader.test.js` in the same commit.
- **The cache is per worktree.** Run `--refresh` in a new worktree. A cached
  copy is used for 7 days.
- **The leaderboard page is not an API.** Artificial Analysis can change its
  format. The tool stops with an error when it finds no model row.
- **models.dev is not the provider.** Only the `/models` endpoint of the
  provider shows the models that the provider offers now. Use the live
  loading test to confirm a model before you add or remove it.
- **`--write` does not add or remove a model.** Use `--add` for a new model.
  Remove a model by hand, and only after the live loading test confirms that
  the provider no longer serves it.
- **A generic model name is not a snapshot.** A generic name refers to the
  latest snapshot on Artificial Analysis. Keep the generic `aa_slug`. Do not
  change it to the slug of a dated release.
- **A slug of a different model.** When Artificial Analysis renames a slug,
  the tool reports the new slug. Check that the page names the same model
  before you accept the change.

## Files

- `data/models-generic.json`, `data/models-openai.json`: the catalogs
- `tools/catalog-sources.js`: downloads and caches the sources
- `tools/catalog-check.js`: cross-check, `--write`, `--add`
- `tests/model-loader.test.js`, `tests/catalog-cross-check.test.js`
- `dev-notes.md`: the reference of the tool, "Model Catalog Update"

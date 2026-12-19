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

The catalog files are `data/models-generic.json` (Nebius Token Factory and the
shared models) and `data/models-openai.json` (OpenAI models). Each file is a
JSON array in the order of the release dates, newest first. A refresh also
changes the documentation and the tests, so expect more than two files in the
commit.

The authority of each field is in `AGENTS.md` ("Provider Model Catalogs").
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
   source. Record the time.

3. **Read the current catalog version.**

   ```bash
   grep -ho '"AA_index_version": "[^"]*"' data/models-*.json | sort | uniq -c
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
   - The line `Values that --write changes: <n> in <m> entries`. The line
     after it gives the count for each field.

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
   for some models. Before you accept a `null`, check the source that the
   report names for the entry.

   - A leaderboard model: open the leaderboard and read the Intelligence
     column of the row. The column shows `--` for a model without an index.
   - A model page model (the report writes `(model page)`): open
     `https://artificialanalysis.ai/models/<slug>`. The page shows `N/A`
     above `Artificial Analysis Intelligence Index`.

   A `null` is correct when the source shows no index. A source that shows a
   number is a mismatch between the source and the tool. Stop and report it.
   Never put back a value from the previous index version.

   The tool does not read the model page of a leaderboard model that has no
   index. Thus open the page of at least two leaderboard `null` entries. A
   page that shows a number while the leaderboard row shows `--` is a risk to
   report before you write the catalogs.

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

    `tests/model-loader.test.js` asserts values from the shipped catalogs
    ("the shipped catalog resolves ..."). Update the asserted value when a
    shipped value changes. Do not weaken the test to a count.
    `tests/model-catalog.test.js` reads the same files, but it asserts the
    shape and the null consistency of the entries, so it needs no change when
    only a value changes.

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
    - each entry that lost its index, with its source (a leaderboard row with
      `--`, or a deprecated model page that shows `N/A`)
    - the entries that Artificial Analysis does not list, and the `aa_slug`
      that two entries share, when the refresh found one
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
  leaderboard row shows `--` in the Intelligence column.
- Artificial Analysis no longer lists the model on the leaderboard. The page
  of a deprecated model shows `N/A`.

The catalog then has `null` in `AA_intelligence_index` and `null` in
`AA_index_version`. The selection "Select top 5 intelligent" uses only the
entries with an index.

During a rebase, many leaderboard rows have no index. In the version 5.1
rollout, 173 of the 214 models on the leaderboard had no index. A `null` is
the expected state at that time. It is not an error.

An example of the version 5.1 update of these catalogs: 34 entries changed.
12 got a new index and a new version. 22 lost the index. 10 of the 22 are
deprecated models, which the tool reads from the model page. The other 12 are
models that the leaderboard lists without an index.

## Retire a model

A catalog entry gives metadata only. It does not give the model. When a
provider still serves a retired id, the app still lists that id, and the
benchmarks still run. The metadata columns show `-`.

Retire an entry only when both conditions are true:

- Artificial Analysis marks the model deprecated. Its model page shows `N/A`.
- The provider of the catalog does not list the model. Read the models.dev
  row: `nebius` for the shared catalog, `openai` for the OpenAI catalog.

Do not retire an entry that the provider row still lists, also when
Artificial Analysis marks it deprecated. Artificial Analysis retires a model
from its leaderboard. The provider can still serve the model.

Keep an entry of the OpenAI catalog when the id is an alias that OpenAI
serves, also when models.dev has no row for it.

`--add` does not put a removed model back. Restore it from git, or build the
entry again.

After a removal, run `node --test tests/*.test.js`. A test that asserts a
removed id must move to a model that stays. Write the removed ids in the
commit message.

## Pitfalls

- **A test can read the project cache.** `tests/catalog-cross-check.test.js`
  uses the project cache when a test does not pass `cacheDir`. A cached model
  page then answers for a fixture, and the test fails after a real refresh.
  A test that injects a fetch must also pass its own empty cache directory
  (`makeCache()`).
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

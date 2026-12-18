const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const projectRoot = path.join(__dirname, "..");
const CATALOG_FILES = ["data/models-generic.json", "data/models-openai.json"];

// The source cache of tools/catalog-sources.js is about 50 MB of downloaded
// data. It must stay out of git.
test("the source cache directory is git-ignored", () => {
  const { DEFAULT_CACHE_DIR } = require("../tools/catalog-sources.js");
  const relative = path.relative(projectRoot, DEFAULT_CACHE_DIR).split(path.sep);
  const rules = fs.readFileSync(path.join(projectRoot, ".gitignore"), "utf8").split(/\r?\n/).map((line) => line.trim());
  // A rule for the cache directory or for a directory above it ignores it.
  const ignored = rules.some((rule) => {
    const match = rule.match(/^\/?((?:[\w.-]+\/)*[\w.-]+)\/?$/);
    if (!match) return false;
    const parts = match[1].split("/");
    return parts.every((part, index) => part === relative[index]);
  });
  assert.equal(ignored, true, `.gitignore has no rule for ${relative.join("/")}`);
});

// The shipped catalogs must agree with the field names that js/model-loader.js
// and tools/catalog-check.js read. A catalog edit that uses the old field name
// (`aa_intelligence_index`) makes the loader ignore the index, and the
// "Select top 5 intelligent" shortcut loses the model without an error.

test("every catalog entry has the AA index fields with the current names", () => {
  for (const file of CATALOG_FILES) {
    const entries = JSON.parse(fs.readFileSync(path.join(projectRoot, file), "utf8"));
    assert.ok(Array.isArray(entries), `${file} must contain an array of models`);
    for (const entry of entries) {
      const label = `${file}: ${entry.model_id}`;
      assert.equal(Object.hasOwn(entry, "aa_intelligence_index"), false, `${label} has the old field name aa_intelligence_index`);
      assert.equal(Object.hasOwn(entry, "AA_intelligence_index"), true, `${label} has no AA_intelligence_index field`);
      assert.equal(Object.hasOwn(entry, "AA_index_version"), true, `${label} has no AA_index_version field`);
    }
  }
});

test("an AA index has a version, and an entry without an index has no version", () => {
  for (const file of CATALOG_FILES) {
    const entries = JSON.parse(fs.readFileSync(path.join(projectRoot, file), "utf8"));
    for (const entry of entries) {
      const label = `${file}: ${entry.model_id}`;
      const index = entry.AA_intelligence_index;
      const version = entry.AA_index_version;
      if (index == null) {
        assert.equal(version, null, `${label} has no index, so it must not have a version`);
        continue;
      }
      assert.ok(Number.isInteger(index) && index >= 0, `${label}: AA_intelligence_index must be a positive integer or null`);
      assert.match(String(version), /^\d+(\.\d+)*$/, `${label}: AA_index_version must be a version such as "5.0.2"`);
    }
  }
});

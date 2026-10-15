const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const projectRoot = path.join(__dirname, "..");

test("application version is a positive integer and renders in the header", () => {
  const source = fs.readFileSync(path.join(projectRoot, "js", "version.js"), "utf8");
  const versionElement = { textContent: "" };
  const context = vm.createContext({
    document: {
      querySelector: (selector) => (selector === "#app-version" ? versionElement : null),
    },
  });
  vm.runInContext(`${source}\nthis.__version = ZEBRA_BENCH_VERSION;`, context);

  assert.equal(Number.isInteger(context.__version), true);
  assert.ok(context.__version > 0);
  assert.equal(versionElement.textContent, `v${context.__version}`);

  const html = fs.readFileSync(path.join(projectRoot, "index.html"), "utf8");
  assert.match(html, /<script src="js\/version\.js" defer><\/script>/);
  assert.match(html, /id="app-version"[\s\S]*assets\/github-badge\.svg/);
});

test("GitHub badge is local and does not depend on Shields", () => {
  const html = fs.readFileSync(path.join(projectRoot, "index.html"), "utf8");
  const badgePath = path.join(projectRoot, "assets", "github-badge.svg");
  const badge = fs.readFileSync(badgePath, "utf8");

  assert.doesNotMatch(html, /shields\.io/i);
  assert.match(html, /src="assets\/github-badge\.svg"/);
  assert.match(badge, /View on GitHub/);
  assert.match(badge, /aria-label="GitHub"/);
});

test("GitHub badge links to the zebrabench repository", () => {
  const html = fs.readFileSync(path.join(projectRoot, "index.html"), "utf8");

  assert.match(html, /class="github-badge-link" href="https:\/\/github\.com\/sujee\/zebrabench" target="_blank" rel="noopener"/);
  assert.doesNotMatch(html, /practical-llm-evals/);
});

test("header credits sujee.dev with a secure external link", () => {
  const html = fs.readFileSync(path.join(projectRoot, "index.html"), "utf8");

  assert.match(html, /class="author-credit">by <a href="https:\/\/sujee\.dev\/" target="_blank" rel="noopener">sujee\.dev<\/a>/);
});

test("the browser title and header carry the zebra emoji", () => {
  const html = fs.readFileSync(path.join(projectRoot, "index.html"), "utf8");

  assert.match(html, /<title>🦓 ZebraBench — LLM benchmarks in your browser<\/title>/);
  assert.match(html, /<h1>🦓 ZebraBench<\/h1>/);
  assert.match(html, /class="hero-tagline">Benchmark LLM inference endpoints right in your browser\.<\/p>/);
});

test("the brand name is defined once in bench-utils and reused across scripts", () => {
  const jsDir = path.join(projectRoot, "js");
  const sources = fs
    .readdirSync(jsDir)
    .filter((name) => name.endsWith(".js"))
    .map((name) => [name, fs.readFileSync(path.join(jsDir, name), "utf8")]);

  const benchUtils = sources.find(([name]) => name === "bench-utils.js")[1];
  assert.match(benchUtils, /^const APP_NAME = "ZebraBench";$/m);

  for (const [name, source] of sources) {
    // No script should hard-code the bracketed runtime label; the console
    // prefixes must reference the shared constant instead.
    assert.doesNotMatch(source, /\[ZebraBench\]/, `${name} hard-codes the brand label`);
  }
  assert.ok(
    sources.some(([, source]) => /\[\$\{APP_NAME\}\]/.test(source)),
    "expected at least one script to use the APP_NAME constant",
  );
});

test("repository instructions reserve version bumps for approved main-only publishing", () => {
  const instructions = fs.readFileSync(path.join(projectRoot, "AGENTS.md"), "utf8");
  assert.match(instructions, /Do not increment the version for ordinary commits\./);
  assert.match(instructions, /Increment it by exactly one only when publishing\./);
  assert.match(instructions, /A publish must contain exactly one version increment/);
  assert.match(instructions, /Use integers only/);
  assert.match(instructions, /Never commit or push automatically\./);
  assert.match(instructions, /explicit approval before each commit and before each push\./);
  assert.match(instructions, /Publishing happens only from the `main` branch/);
  assert.match(instructions, /push `main` to `origin`/i);
  assert.match(instructions, /Push to `origin` only from the `main` worktree/);

  // The publishing sequence is ordered: sync with main and go green *before* the
  // version changes, then merge into main and push from main's worktree.
  const steps = [
    "1. **Commit everything in the current worktree.**",
    "2. **Merge `main` into the working branch**",
    "3. **Run the full test suite** in the working worktree",
    "4. **Increment the version**",
    "5. **Merge the working branch into `main`**",
    "6. **Run the full test suite in the `main` worktree.**",
    "7. **Ask for explicit push approval, then push `main` to `origin` from the `main` worktree.**",
  ];
  steps.forEach((step) => {
    assert.ok(instructions.includes(step), `AGENTS.md is missing the publishing step: ${step}`);
  });
  const positions = steps.map((step) => instructions.indexOf(step));
  assert.deepEqual(
    positions,
    [...positions].sort((left, right) => left - right),
    "AGENTS.md publishing steps must stay in order",
  );
});

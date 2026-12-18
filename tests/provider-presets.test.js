const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const projectRoot = path.join(__dirname, "..");
const source = fs.readFileSync(path.join(projectRoot, "js", "presets.js"), "utf8");
const html = fs.readFileSync(path.join(projectRoot, "index.html"), "utf8");

function loadPresets() {
  const context = vm.createContext({});
  vm.runInContext(`${source}\nthis.__presets = {
    endpointPresets,
  };`, context);
  return context.__presets;
}

// Converts a vm-realm object into a plain object from this realm, so
// deepStrictEqual can compare prototypes.
const plain = (value) => JSON.parse(JSON.stringify(value));

// The option values of the connection form's provider menu.
function providerMenuValues() {
  const menu = html.match(/<select id="provider"[\s\S]*?<\/select>/);
  assert.ok(menu, 'index.html must contain a <select id="provider"> menu');
  return [...menu[0].matchAll(/<option value="([^"]+)"/g)].map((match) => match[1]);
}

test("the provider menu offers OpenRouter", () => {
  assert.ok(providerMenuValues().includes("openrouter"));
});

test("OpenRouter has an endpoint preset", () => {
  const { endpointPresets } = loadPresets();

  assert.deepEqual(
    plain(endpointPresets.openrouter),
    {
      endpoint: "https://openrouter.ai/api/v1",
      hint: "OpenRouter OpenAI-compatible API base URL.",
    },
  );
});

test("the provider menu offers OpenCode Go and OpenCode Zen", () => {
  const values = providerMenuValues();
  assert.ok(values.includes("opencodego"));
  assert.ok(values.includes("opencodezen"));
});

test("OpenCode Go and OpenCode Zen have endpoint presets", () => {
  const { endpointPresets } = loadPresets();

  assert.deepEqual(
    plain(endpointPresets.opencodego),
    {
      endpoint: "https://opencode.ai/inference/go/openai/v1",
      hint: "OpenCode Go subscription OpenAI-compatible API base URL.",
    },
  );
  assert.deepEqual(
    plain(endpointPresets.opencodezen),
    {
      endpoint: "https://opencode.ai/inference/openai/v1",
      hint: "OpenCode Zen (pay-as-you-go Console) OpenAI-compatible API base URL.",
    },
  );
});

test("every provider menu entry except Custom has an endpoint preset", () => {
  const { endpointPresets } = loadPresets();

  const withoutPreset = providerMenuValues().filter((provider) => (
    provider !== "custom" && !endpointPresets[provider]
  ));

  assert.deepEqual(withoutPreset, []);
});

test("every endpoint preset appears in the provider menu", () => {
  const { endpointPresets } = loadPresets();

  const menu = providerMenuValues();
  const missingFromMenu = Object.keys(endpointPresets).filter((provider) => (
    !menu.includes(provider)
  ));

  assert.deepEqual(missingFromMenu, []);
});

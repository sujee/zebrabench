const ZEBRA_BENCH_VERSION = 21;

const appVersionElement = document.querySelector("#app-version");
if (appVersionElement) {
  appVersionElement.textContent = `v${ZEBRA_BENCH_VERSION}`;
}

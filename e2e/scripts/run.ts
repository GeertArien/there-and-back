// `pnpm e2e -- <playwright options>`: pnpm passes the `--` on to the script,
// and Playwright would then read every option after it as a file filter
// (`--repeat-each 3` would silently do nothing). This drops the separator and
// runs `playwright test` with the rest.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const args = process.argv.slice(2).filter((arg) => arg !== "--");
const cli = createRequire(import.meta.url).resolve("@playwright/test/cli");
const result = spawnSync(process.execPath, [cli, "test", ...args], { stdio: "inherit" });
process.exit(result.status ?? 1);

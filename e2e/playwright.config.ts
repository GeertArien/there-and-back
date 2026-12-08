import { defineConfig } from "@playwright/test";
import {
  BASE_URL,
  FAKE_AI_KEY,
  FAKE_AI_PORT,
  FEATURE_REQUESTS_REPO,
  ISSUE_SERVER_KEY,
  ISSUE_SERVER_PORT,
  PORT,
  SIGNIN_URL,
  TOKEN,
  TOOL_SERVER_KEY,
  TOOL_SERVER_PORT,
} from "./env";

// Browser tests against the built app, as it runs in the container: the
// server from apps/server/dist serving apps/web/dist, with the scripted
// assistant, the fixture routing and geocoding, and the built-in fixture
// search tool server, so nothing here touches the network. `pnpm build` first; `pnpm e2e` from the root.

const CI = Boolean(process.env.CI);

export default defineConfig({
  testDir: "./tests",
  // Tests share one server and database; each makes its own trip.
  fullyParallel: true,
  workers: CI ? 2 : 4,
  forbidOnly: CI,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 5_000 },
  reporter: CI ? [["list"], ["html", { open: "never" }]] : [["list"]],
  use: {
    baseURL: BASE_URL,
    trace: CI ? "retain-on-failure" : "off",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "phone",
      testIgnore: /desktop\.spec\.ts$/,
      use: {
        browserName: "chromium",
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        hasTouch: true,
        isMobile: true,
      },
    },
    // The wide layout (decision 55): its own tests, at a laptop's size with a mouse.
    {
      name: "desktop",
      testMatch: /desktop\.spec\.ts$/,
      use: {
        browserName: "chromium",
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 1,
        hasTouch: false,
        isMobile: false,
      },
    },
  ],
  webServer: [
    {
      command: "node scripts/start-server.ts",
      url: `${BASE_URL}/api/health`,
      // A fresh database per run, so never an already running server.
      reuseExistingServer: false,
      // Stopped with SIGTERM, so the start script can remove its temporary database.
      gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
      timeout: 60_000,
      stdout: "ignore",
      stderr: "pipe",
      env: {
        PORT: String(PORT),
        HOST: "127.0.0.1",
        NODE_ENV: "production",
        API_AUTH_TOKEN: TOKEN,
        AI_PROVIDER: "scripted",
        ROUTING_PROVIDER: "fixture",
        GEOCODING_PROVIDER: "fixture",
        IMAGES_PROVIDER: "fixture",
        // The fake endpoints the Settings → AI and Tool servers tests talk to (scripts/start-server.ts).
        E2E_FAKE_AI_PORT: String(FAKE_AI_PORT),
        E2E_FAKE_AI_KEY: FAKE_AI_KEY,
        E2E_TOOL_SERVER_PORT: String(TOOL_SERVER_PORT),
        E2E_TOOL_SERVER_KEY: TOOL_SERVER_KEY,
        // Feature requests (feature-requests.spec.ts): the repository, and the issue tools' server.
        FEATURE_REQUESTS_REPO,
        E2E_ISSUE_SERVER_PORT: String(ISSUE_SERVER_PORT),
        E2E_ISSUE_SERVER_KEY: ISSUE_SERVER_KEY,
      },
    },
    // The same build in sign-in mode, with the fake identity provider (signin.spec.ts).
    {
      command: "node scripts/start-signin-server.ts",
      url: `${SIGNIN_URL}/api/health`,
      reuseExistingServer: false,
      gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
      timeout: 60_000,
      stdout: "ignore",
      stderr: "pipe",
      env: {
        HOST: "127.0.0.1",
        NODE_ENV: "production",
        AI_PROVIDER: "scripted",
        ROUTING_PROVIDER: "fixture",
        GEOCODING_PROVIDER: "fixture",
        IMAGES_PROVIDER: "fixture",
      },
    },
  ],
});

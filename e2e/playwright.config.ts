import { defineConfig, devices } from "@playwright/test";
import { BASE_URL } from "./support/app";

// Started by e2e/run.ts, which builds and serves the app first.
export default defineConfig({
  testDir: "./browser",
  outputDir: "./.output/browser",
  fullyParallel: true,
  workers: 4,
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: [["list"], ["html", { outputFolder: "./.output/report", open: "never" }]],
  use: {
    ...devices["Pixel 7"],
    // Let pages be frozen and brought back by the Back button, as in a normal browser; sign-out.spec.ts depends on it.
    // Playwright turns that off, and its default headless shell can't do it at all, so this uses full Chromium.
    channel: "chromium",
    launchOptions: { ignoreDefaultArgs: ["--disable-back-forward-cache"] },
    baseURL: BASE_URL,
    locale: "en-US",
    timezoneId: "Europe/Berlin",
    actionTimeout: 10_000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
});

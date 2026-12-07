import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { openMainMenu } from "./menu-header-smoke.mjs";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ locale: "en-US" });
  page.setDefaultTimeout(8000);
  const message = "Could not check for updates. Try again later.";
  await page.route("http://dirlume.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
  });
  await page.addInitScript((message) => {
    const home = /Windows/.test(navigator.userAgent) ? "C:\\fixture" : "/fixture";
    const params = new URL(location.href).searchParams;
    const showHighlights = params.has("highlights");
    const release = { version: "1.5.0", highlights: ["Destination highlight."], previousHighlights: [
      { version: "1.4.0", highlights: ["Second skipped highlight."] },
      { version: "1.3.0", highlights: ["First skipped highlight."] },
    ] };
    const startupListing = showHighlights ? new Promise((resolve) => { window.finishStartupListing = resolve; }) : null;
    localStorage.setItem("dirlume.preferences.v1", JSON.stringify({ showStatusBar: true }));
    window.isTauri = true;
    window.triggers = [];
    window.checkedDiagnostics = [];
    window.openedLinks = [];
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      transformCallback: () => 1,
      invoke: async (command, args) => {
        if (command === "locations") return [{ label: "Home", path: home }];
        if (command === "list_directory") {
          if (startupListing) await startupListing;
          return { path: args.path, parent: null, entries: [], omitted: 0 };
        }
        if (command === "installed_release") return params.has("history")
          ? { ...release, showOnStartup: !sessionStorage.getItem("history-dismissed") }
          : { version: "0.9.5", highlights: ["Release highlight fixture."], showOnStartup: showHighlights };
        if (command === "acknowledge_release" && params.has("history")) sessionStorage.setItem("history-dismissed", "true");
        if (command === "build_version") return "0.9.5+1203";
        if (command === "report_diagnostic") window.checkedDiagnostics.push(args);
        if (command === "open_web_link") window.openedLinks.push(args.href);
        if (command === "check_for_update") {
          if (params.has("offer")) return {
            ...release, kind: "debian", url: "https://github.com/agrynco/dirlume/releases/download/v1.5.0/Dirlume_1.5.0_amd64.deb",
          };
          if (params.has("history")) return null;
          window.triggers.push(args.trigger);
          if (window.triggers.length === 3) return null;
          throw { message, updateCause: { stage: "release_api", reason: "timeout", httpStatus: null } };
        }
        return null;
      },
    };
  }, message);
  await page.goto("http://dirlume.test/");
  await page.waitForFunction(() => window.triggers.length === 1);
  const status = page.locator(".statusbar");
  await status.waitFor();
  assert.equal(await status.getByRole("alert").count(), 0);

  const help = await openMainMenu(page, "Help");
  await help.getByRole("menuitem", { name: "About", exact: true }).click();
  const about = page.getByRole("dialog", { name: "About", exact: true });
  const version = "0.9.5+1203";
  await about.getByText(version, { exact: true }).waitFor();
  await about.getByRole("button", { name: "Close", exact: true }).click();
  await about.waitFor({ state: "hidden" });

  const checkManually = async () => {
    const menu = await openMainMenu(page, "Help");
    await menu.getByRole("menuitem", { name: "Check for updates", exact: true }).click();
  };
  await checkManually();
  await status.getByRole("alert").filter({ hasText: message }).waitFor();
  const commands = await openMainMenu(page, "Commands");
  const search = page.getByRole("searchbox", { name: "Find a command", exact: true });
  await search.fill("Check for updates");
  await commands.getByRole("menuitem", { name: "Check for updates", exact: true }).waitFor();
  await search.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Check for updates", exact: true });
  await dialog.getByText("Dirlume is up to date.").waitFor();
  await dialog.getByText("Version", { exact: true }).waitFor();
  await dialog.getByText(version, { exact: true }).waitFor();
  const close = dialog.getByRole("button", { name: "Close", exact: true });
  assert.ok(await close.evaluate((button) => button === document.activeElement));
  const donate = dialog.getByRole("button", { name: "Donate via monobank", exact: true });
  await page.keyboard.press("Shift+Tab");
  assert.ok(await donate.evaluate((button) => button === document.activeElement));
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.openedLinks.length === 1);
  assert.deepEqual(await page.evaluate(() => window.openedLinks), ["https://send.monobank.ua/jar/6ZninEa3R4"]);
  assert.ok(await dialog.isVisible());

  const checks = await page.evaluate(() => ({ triggers: window.triggers, diagnostics: window.checkedDiagnostics }));
  assert.deepEqual(checks.triggers, ["automatic", "manual", "manual"]);
  assert.ok(!checks.diagnostics.some(({ operation }) => operation === "check_for_update" || operation === "desktop_action"));
  console.log("Verified quiet startup checks, version parity with About, manual update status, donation, and diagnostic deduplication.");

  await page.goto("http://dirlume.test/?highlights");
  const highlights = page.getByRole("dialog", { name: "What's new", exact: true });
  await highlights.getByText("Release highlight fixture.", { exact: true }).waitFor();
  await page.evaluate(() => window.finishStartupListing());
  await page.locator(".terminal-card[data-compact] .terminal-surface").waitFor({ state: "attached" });
  await highlights.getByRole("button", { name: "Close", exact: true }).click();
  await page.waitForFunction(() => document.activeElement?.id === "left-files");
  console.log("Verified startup highlights return focus to the file pane after the compact shell starts.");

  async function checkHistory(dialog) {
    await dialog.getByText("First skipped highlight.", { exact: true }).waitFor();
    const sections = dialog.locator(".release-note-version");
    assert.deepEqual(await sections.locator("h3").allTextContents(), ["1.5.0", "1.4.0", "1.3.0"]);
    const link = sections.getByRole("link", { name: "Full release notes for 1.4.0", exact: true });
    await link.press("Enter");
    await page.waitForFunction(() => window.openedLinks.includes("https://github.com/agrynco/dirlume/releases/tag/v1.4.0"));
  }
  await page.setViewportSize({ width: 420, height: 590 });
  await page.goto("http://dirlume.test/?offer");
  const offered = page.getByRole("dialog", { name: "Update available", exact: true });
  await checkHistory(offered);
  await offered.getByRole("button", { name: "Download Debian package", exact: true }).waitFor();
  await offered.getByRole("button", { name: "Later", exact: true }).click();
  await page.goto("http://dirlume.test/?history");
  await checkHistory(highlights);
  await highlights.getByRole("button", { name: "Close", exact: true }).click();
  await page.waitForFunction(() => sessionStorage.getItem("history-dismissed") === "true");
  await page.setViewportSize({ width: 960, height: 690 });
  await page.reload();
  await page.locator("#left-files").waitFor();
  assert.equal(await highlights.isVisible(), false);
  const reopenedHelp = await openMainMenu(page, "Help");
  await reopenedHelp.getByRole("menuitem", { name: "What's new", exact: true }).click();
  await checkHistory(highlights);
  console.log("Verified skipped stable release sections and links in the Debian offer, at startup, and from Help after restart.");
} finally {
  await browser.close();
}

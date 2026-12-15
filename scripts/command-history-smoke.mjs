import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

const bash = 'if nginx -t; then\n    tail -n 100 /var/log/nginx/access.log |\n        grep "GET\n          /health"\nfi';
const powershell = 'Get-ChildItem -Path "C:\\logs" |\n    Select-String -Pattern "GET\n    /health"';
const unknown = 'echo --unknown "one" | second';
const long = "echo " + "unbroken".repeat(40);
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const [platform, userAgent, theme] of [
    ["Windows", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "light"],
    ["Ubuntu", "Mozilla/5.0 (X11; Linux x86_64)", "dark"],
  ]) {
    const windows = platform === "Windows";
    await testSharedHistory(browser, userAgent, windows);
    const page = await browser.newPage({ userAgent, viewport: { width: 1100, height: 680 } });
    try {
      page.setDefaultTimeout(8000);
      await page.route("http://dirlume.test/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
      });
      await page.addInitScript(({ windows, theme, bash, powershell, unknown, long }) => {
        const folder = windows ? "C:\\fixture" : "/fixture";
        const date = Date.now();
        localStorage.setItem("dirlume.preferences.v1", JSON.stringify({ theme }));
        localStorage.setItem("dirlume.command-history", JSON.stringify([
          ...(windows ? [{ text: powershell, date, source: "local" }] : []),
          { text: bash, date, source: windows ? "ssh" : "local" },
          { text: long, date, source: "local" },
          unknown,
        ]));
        window.historyTerminalWrites = [];
        window.__TAURI_INTERNALS__ = {
          transformCallback: () => 1,
          invoke: async (name, args) => {
            if (name === "locations") return [{ label: "Home", path: folder }];
            if (name === "list_directory") return { path: args.path, parent: null, omitted: 0, entries: [] };
            if (name === "file_icons" || name === "installed_fonts") return [];
            if (name === "open_terminal") return false;
            if (name === "write_terminal") window.historyTerminalWrites.push(args.data);
            return null;
          },
        };
      }, { windows, theme, bash, powershell, unknown, long });
      await page.goto("http://dirlume.test/");
      await page.locator(`html[data-theme="${theme}"]`).waitFor();
      const field = page.locator(".terminal-card:not([hidden]) .xterm-helper-textarea");
      await field.press("Alt+F8");
      const history = page.getByRole("dialog", { name: "Command history", exact: true });
      const search = history.getByRole("searchbox", { name: "Search commands" });
      await search.waitFor();
      assert.ok((await history.boundingBox()).width >= 640);
      const bashRow = history.getByRole("button", { name: /if nginx/ });
      const colors = (row) => row.locator("code span").evaluateAll((spans) => new Set(spans.map((span) => getComputedStyle(span).color)).size);
      assert.equal(await bashRow.locator("code").textContent(), bash);
      assert.equal(await bashRow.locator(".syntax-string").textContent(), '"GET\n          /health"');
      assert.deepEqual(await bashRow.locator(".syntax-property").allTextContents(), ["-t", "-n"]);
      assert.ok((await bashRow.locator(".syntax-keyword").allTextContents()).includes("|"));
      assert.ok(await colors(bashRow) >= 3);
      if (windows) {
        const row = history.getByRole("button", { name: /Get-ChildItem/ });
        assert.deepEqual(await row.locator(".syntax-property").allTextContents(), ["-Path", "-Pattern"]);
        assert.equal(await row.locator(".syntax-keyword").textContent(), "|");
        assert.deepEqual(await row.locator(".syntax-string").allTextContents(), ['"C:\\logs"', '"GET\n    /health"']);
        assert.ok(await colors(row) >= 3);
      }
      const fallback = history.getByRole("region", { name: "Unknown date", exact: true }).getByRole("button", { name: unknown, exact: true });
      assert.equal(await fallback.locator("code").textContent(), unknown);
      assert.equal(await fallback.locator("code span").count(), 0);
      if (process.env.DIRLUME_COMMAND_HISTORY_PREVIEW) await history.screenshot({ path: `.smoke/command-history-767-${theme}.png` });
      await page.setViewportSize({ width: 400, height: 420 });
      assert.ok((await history.boundingBox()).width <= 400);
      assert.equal(await history.locator(".dialog-body").evaluate((body) => body.scrollWidth <= body.clientWidth), true);
      await search.fill("nginx access.log");
      assert.equal(await history.locator(".command-history-group button").count(), 1);
      await bashRow.press("Enter");
      const payload = Buffer.from(bash).toString("base64");
      await page.waitForFunction((payload) => window.historyTerminalWrites.some((data) => data.includes(payload)), payload);
      assert.equal((await page.evaluate(() => window.historyTerminalWrites)).some((data) => data.endsWith("\r")), false);
      assert.equal(await field.evaluate((element) => element === document.activeElement), true);
      console.log(`Verified ${platform} command history sizing, ${theme} syntax colors, and multiline recall without submission.`);
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
}

async function testSharedHistory(browser, userAgent, windows) {
  const context = await browser.newContext({ userAgent });
  try {
    context.setDefaultTimeout(8000);
    await context.route("https://dirlume.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
    });
    await context.addInitScript((windows) => {
      const path = windows ? "C:\\fixture" : "/fixture";
      window.writes = [];
      window.__TAURI_INTERNALS__ = {
        transformCallback: () => 1,
        invoke: async (command, args) => {
          if (command === "locations") return [{ label: "Home", path }];
          if (command === "list_directory") return { path, parent: null, entries: [], omitted: 0 };
          if (command === "file_icons" || command === "installed_fonts") return [];
          if (command === "open_terminal") {
            const marker = (value) => args.output.onmessage({ event: "data",
              data: btoa("\x1b]2;" + args.request.promptToken + ":" + value + "\x07") });
            window.submit = (text) => marker("command:1:" + btoa(text));
            marker("0:" + btoa(path) + ":0::" + (windows ? "powershell" : "bash"));
            return true;
          }
          if (command === "write_terminal") window.writes.push(args.data);
          return null;
        },
      };
    }, windows);
    const pages = await Promise.all([1, 2, 3].map(async () => {
      const page = await context.newPage();
      await page.goto("https://dirlume.test/");
      await page.waitForFunction(() => !!window.submit);
      return page;
    }));
    await Promise.all(pages.map((page, i) => page.evaluate((n) => window.submit("echo " + n), i)));
    const commands = await pages[0].evaluate(async () => {
      const key = "dirlume.command-history";
      for (let i = 0; i < 100; i++) {
        const items = JSON.parse(localStorage.getItem(key) ?? "[]");
        if (items.length === 3) return items.map(({ text }) => text);
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      return [];
    });
    assert.deepEqual([...commands].sort(), ["echo 0", "echo 1", "echo 2"]);
    for (const page of pages) {
      const input = page.locator(".terminal-card:not([hidden]) textarea");
      await input.press("Alt+F8");
      const choices = page.locator(".command-history-group button");
      await choices.nth(2).waitFor();
      assert.deepEqual(await choices.allTextContents(), commands);
      await page.keyboard.press("Escape");
      await input.press("ArrowUp");
      await input.press("ArrowUp");
      await input.press("ArrowDown");
      await page.waitForFunction(() => window.writes.filter((s) => s.includes("echo")).length === 3);
      assert.deepEqual(await page.evaluate(() => window.writes.filter((s) => s.includes("echo")).map((s) => s.replace(/^\x7f+/, ""))),
        [commands[0], commands[1], commands[0]]);
      await input.press("ArrowDown");
      await input.pressSequentially("xyz");
      await input.press("ArrowLeft");
      await input.press("ArrowUp");
      await input.press("ArrowDown");
      await page.waitForFunction(() => window.writes.at(-1)?.endsWith("xyz\x1b[D"));
      assert.equal(await page.evaluate(() => window.writes.some((s) => /[\r\n]/.test(s))), false);
    }
    console.log("Verified concurrent submissions and shared arrow recall in three windows.");
  } finally {
    await context.close();
  }
}

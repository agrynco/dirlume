import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

const tick = "`";
const powerShell = ["$env:StartUtc = '2026-01-01T00:00:00Z'", "$env:EndUtcExclusive = '2027-01-01T00:00:00Z'",
  "", "& 'tool.exe' " + tick, "    -i 'example.sql'"].join("\n");
const typeScript = 'const label: string = "' + "Long line ".repeat(35) + '";';
const unknown = "    <script>Literal markup</script>";
const fence = (language, text) => [tick.repeat(3) + language, text, tick.repeat(3)].join("\n");
const source = ["# Markdown code", "An inline " + tick + "example" + tick + " stays in this paragraph.",
  fence("powershell", powerShell), fence("ts", typeScript), fence("", "  Unclassified text"), fence("unknown-test-language", unknown)].join("\n\n");

async function verifyCodeBlocks(markdown) {
  const blocks = markdown.locator(".markdown-code-block");
  await blocks.nth(3).waitFor();
  const ps = blocks.nth(0).locator("code");
  const variable = ps.locator(".syntax-property").filter({ hasText: "$env:StartUtc" });
  const quoted = ps.locator(".syntax-string").filter({ hasText: "2026-01-01T00:00:00Z" });
  await variable.waitFor();
  await quoted.waitFor();
  const color = (element) => element.evaluate((node) => getComputedStyle(node).color);
  assert.notEqual(await color(variable), await color(quoted));
  assert.equal(await ps.textContent(), powerShell + "\n");
  const ts = blocks.nth(1);
  await ts.locator(".syntax-keyword").filter({ hasText: /^const$/ }).waitFor();
  await ts.locator(".syntax-string").waitFor();
  assert.equal(await ts.locator("code").textContent(), typeScript + "\n");
  assert.equal(await blocks.nth(2).locator("code").textContent(), "  Unclassified text\n");
  assert.equal(await blocks.nth(3).locator("code").textContent(), unknown + "\n");
  assert.equal(await blocks.nth(3).locator("script, [class^='syntax-']").count(), 0);
  assert.equal(await markdown.locator("p > code").getByText("example", { exact: true }).count(), 1);
  assert.ok(await ts.evaluate((block) => {
    const style = getComputedStyle(block);
    const reader = block.closest(".markdown");
    block.scrollLeft = block.scrollWidth;
    return block.scrollLeft > 0 && reader.scrollWidth <= reader.clientWidth && style.whiteSpace === "pre" &&
      getComputedStyle(block.parentElement).backgroundColor !== "rgba(0, 0, 0, 0)" && parseFloat(style.paddingLeft) > 0;
  }), "Long lines scroll inside the padded code block.");
  assert.equal(await ps.evaluate((element) => {
    const selection = element.ownerDocument.getSelection();
    selection.selectAllChildren(element);
    return selection.toString();
  }), powerShell);
  return ps;
}

async function checkBlockCopy(page, markdown) {
  const blocks = markdown.locator(".markdown-code-block");
  const buttons = markdown.getByRole("button", { name: "Copy to clipboard", exact: true });
  assert.equal(await buttons.count(), 4);
  const visible = () => buttons.evaluateAll((items) => items.map((item) => Number(getComputedStyle(item).opacity) > 0));
  const first = blocks.first();
  const bounds = await first.boundingBox();
  await first.hover({ position: { x: 8, y: 8 } });
  assert.deepEqual(await visible(), [true, false, false, false]);
  assert.deepEqual(await first.boundingBox(), bounds);
  await buttons.first().hover();
  assert.deepEqual(await visible(), [true, false, false, false]);
  await page.evaluate(() => { window.markdownCodeCopy = null; });
  await buttons.first().click();
  await page.waitForFunction((text) => window.markdownCodeCopy === text, powerShell);
  await markdown.locator("p > code").hover();
  assert.deepEqual(await visible(), [false, false, false, false]);
  const long = blocks.nth(1);
  await long.focus();
  await page.keyboard.press("Tab");
  assert.deepEqual(await visible(), [false, true, false, false]);
  const button = buttons.nth(1);
  assert.ok(await button.evaluate((item) => item === document.activeElement));
  const position = await button.boundingBox();
  const codeArea = await long.boundingBox();
  assert.ok(position.x >= codeArea.x + codeArea.width, "The button stays outside the selectable, scrolling text.");
  assert.ok(await long.evaluate((block) => block.scrollLeft > 0));
  await page.keyboard.press("Enter");
  await page.waitForFunction((text) => window.markdownCodeCopy === text, typeScript);
  await long.evaluate((block) => { block.scrollLeft = 0; });
  assert.deepEqual(await button.boundingBox(), position);
}

const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const colorScheme of ["light", "dark"]) {
    const page = await browser.newPage({ colorScheme, viewport: { width: 910, height: 620 } });
    page.setDefaultTimeout(8000);
    await page.route("http://dirlume.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
    });
    await page.addInitScript((source) => {
      const path = /Windows/.test(navigator.userAgent) ? "C:\\fixture" : "/fixture";
      Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text) => { window.markdownCodeCopy = text; } } });
      window.__TAURI_INTERNALS__ = {
        transformCallback: () => 1,
        invoke: async (command, args) => {
          if (command === "locations") return [{ label: "Home", path }];
          if (command === "list_directory") return { path, parent: null, omitted: 0,
            entries: [{ name: "code.md", directory: false, hidden: false, link: false, size: source.length, modified: null }] };
          if (command === "read_text") return { text: source, encoding: "utf8" };
          if (command === "file_icons") return args.items.map(() => null);
          return null;
        },
      };
    }, source);
    await page.goto("http://dirlume.test/");
    const files = page.locator("#left-files");
    await files.locator('[data-tooltip="code.md"]').click();
    await files.press("F3");
    const viewer = page.getByRole("region", { name: "code.md", exact: true });
    const ps = await verifyCodeBlocks(viewer.locator(".markdown"));
    await ps.evaluate((element) => {
      const { x, y, width, height } = getSelection().getRangeAt(0).getClientRects()[0];
      element.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x + width / 2, clientY: y + height / 2 }));
    });
    await page.getByRole("menuitem", { name: "Copy", exact: true }).click();
    assert.equal(await page.evaluate(() => window.markdownCodeCopy), powerShell);
    await checkBlockCopy(page, viewer.locator(".markdown"));
    await viewer.getByRole("button", { name: "Close document", exact: true }).click();
    await page.getByRole("button", { name: "Quick View", exact: true }).click();
    await verifyCodeBlocks(page.locator(".quick-view .markdown"));
    await checkBlockCopy(page, page.locator(".quick-view .markdown"));
    await page.close();
  }
  console.log("Verified fenced code styling, PowerShell and TypeScript colors, copy fidelity, and scrolling in Viewer and Quick View.");
} finally {
  await browser.close();
}

import assert from "node:assert/strict";
import { editPaneAddress } from "./pane-address-smoke.mjs";
import { pasteTerminal } from "./terminal-smoke-helpers.mjs";

export async function testNativeCompactTerminal(page) {
  const terminal = page.locator(".terminal-card:not([hidden])");
  const input = terminal.locator(".xterm-helper-textarea");
  const files = (side) => page.getByRole("listbox", { name: `${side} files`, exact: true });
  const compact = () => terminal.evaluate((card) => {
    if (!card.hasAttribute("data-compact")) return 0;
    const surface = card.querySelector(".terminal-surface").getBoundingClientRect();
    return [...card.querySelectorAll(".xterm-rows > div")].filter((row) => {
      const { top, height } = row.getBoundingClientRect();
      return top + height / 2 >= surface.top && top + height / 2 < surface.bottom;
    }).length;
  });
  const isFocused = (locator) => locator.evaluate((element) => document.activeElement === element);
  const waitForScreen = (pattern) => page.waitForFunction(({ source, flags }) => {
    const screen = document.querySelector(".terminal-card:not([hidden]) .xterm-accessibility-tree");
    const text = Array.from(screen?.children ?? [], (row) => row.textContent).join("\n");
    return new RegExp(source, flags).test(text);
  }, { source: pattern.source, flags: pattern.flags }, { timeout: 17000 }).catch(async (error) => {
    throw new Error(`Terminal did not display ${pattern}. ${await terminal.innerText()}`, { cause: error });
  });
  const history = () => page.evaluate(() => JSON.parse(localStorage.getItem("dirlume.command-history") ?? "[]"));

  await files("left").waitFor();
  await waitForScreen(/PS .*?>/);
  assert.equal(await compact(), 1);
  await page.waitForFunction(() => document.activeElement?.id === "left-files");
  assert.equal(await page.getByRole("combobox", { name: "Command line", exact: true }).count(), 0);
  const session = await terminal.locator(".terminal-surface").getAttribute("data-terminal-session");
  const sameSession = async () => assert.equal(await terminal.locator(".terminal-surface").getAttribute("data-terminal-session"), session);

  await files("right").focus();
  await page.keyboard.type("Write-Output ('compact-' + 'first-key')");
  assert.equal(await isFocused(input), true);
  await input.press("Enter");
  await waitForScreen(/compact-first-key\s*PS [^\n]*?>\s*$/);
  assert.equal(await compact(), 0);
  await sameSession();
  assert.equal((await history()).filter(({ text }) => text === "Write-Output ('compact-' + 'first-key')").length, 1);

  await input.pressSequentially("$dirlumeCompactFixture = 'retained-session'");
  await input.press("Enter");
  await waitForScreen(/'retained-session'\s*PS [^\n]*?>\s*$/);
  await input.press("F12");
  assert.equal(await compact(), 1);
  await sameSession();
  await input.press("F12");
  await input.press("ArrowUp");
  await waitForScreen(/PS [^\n]*?> \$dirlumeCompactFixture = 'retained-session'\s*$/);
  await input.press("ArrowDown");
  await waitForScreen(/PS [^\n]*?>\s*$/);
  const longDraft = "echo " + "q".repeat(320) + "end";
  await pasteTerminal(input, longDraft);
  await waitForScreen(/end\s*$/);
  for (let cycle = 0; cycle < 3; cycle++) {
    await input.press("F12");
    assert.equal(await compact(), 1);
    await terminal.locator(".terminal-draft-strip").waitFor();
    assert.equal(await terminal.locator(".terminal-surface").getAttribute("data-tooltip"), longDraft);
    await input.press("F12");
    await sameSession();
    await waitForScreen(/PS [^\n]*?> echo (?:q\s*){320}end\s*$/);
  }
  await input.press("Escape");
  await waitForScreen(/PS [^\n]*?>\s*$/);
  await input.press("F12");
  await input.pressSequentially("Write-Output $dirlumeCompactFixture");
  await input.press("Enter");
  await waitForScreen(/\bretained-session\s*PS .*?>\s*$/);
  assert.equal(await compact(), 0);

  await input.pressSequentially("Write-Output ('discard-' + 'this-draft')");
  await input.press("ArrowLeft");
  await input.press("ArrowLeft");
  await input.press("Escape");
  assert.equal(await isFocused(input), true);
  await waitForScreen(/PS .*?>\s*$/);
  await input.press("Escape");
  await page.waitForFunction(() => document.activeElement?.id === "right-files");
  assert.equal((await history()).some(({ text }) => text.includes("this-draft")), false);

  await input.pressSequentially("Write-Output 'waiting-for-key'; [Console]::ReadKey($true).Key");
  await input.press("Enter");
  await waitForScreen(/^waiting-for-key\s*$/m);
  await input.press("Escape");
  await waitForScreen(/^Escape\s*$/m);
  assert.equal(await isFocused(input), true);

  await input.press("F12");
  assert.equal(await compact(), 1);
  const divider = page.getByRole("separator", { name: "Resize terminal", exact: true });
  const bounds = await divider.boundingBox();
  assert.ok(bounds);
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 140, { steps: 4 });
  await page.mouse.up();
  await page.locator(".app.has-terminal").waitFor();
  await sameSession();
  await terminal.getByRole("button", { name: "Close terminal", exact: true }).click();
  await page.locator(".terminal-card[data-compact]:not([hidden])").waitFor();
  for (const side of ["left", "right"]) {
    const path = await page.locator(`#${side}-path`).getAttribute("data-path");
    assert.ok(path);
    const address = await editPaneAddress(page, side);
    await address.fill(path);
    await address.press("Enter");
    assert.equal(await page.locator(`#${side}-path`).getAttribute("data-path"), path);
  }
  await files("left").focus();
}

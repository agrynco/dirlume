import assert from "node:assert/strict";

export async function testNativeCompactTerminal(page) {
  const terminal = page.locator(".terminal-card:not([hidden])");
  const input = terminal.locator(".xterm-helper-textarea");
  const files = (side) => page.getByRole("listbox", { name: `${side} files`, exact: true });
  const compact = () => page.locator(".terminal-card[data-compact]:not([hidden]) .xterm-rows > div").count();
  const isFocused = (locator) => locator.evaluate((element) => document.activeElement === element);
  const waitForScreen = (pattern) => page.waitForFunction(({ source, flags }) => {
    const screen = document.querySelector(".terminal-card:not([hidden]) .xterm-accessibility-tree");
    return screen && new RegExp(source, flags).test(screen.textContent);
  }, { source: pattern.source, flags: pattern.flags });
  const history = () => page.evaluate(() => JSON.parse(localStorage.getItem("dirlume.command-history") ?? "[]"));

  await files("left").waitFor();
  await waitForScreen(/PS .*?>/);
  assert.equal(await compact(), 1);
  assert.equal(await isFocused(files("left")), true);
  assert.equal(await page.getByRole("combobox", { name: "Command line", exact: true }).count(), 0);
  const session = await terminal.locator(".terminal-surface").getAttribute("data-terminal-session");
  const sameSession = async () => assert.equal(await terminal.locator(".terminal-surface").getAttribute("data-terminal-session"), session);

  await files("right").focus();
  await page.keyboard.type("Write-Output ('compact-' + 'first-key')");
  assert.equal(await isFocused(input), true);
  await input.press("Enter");
  await waitForScreen(/compact-first-key/);
  assert.equal(await compact(), 0);
  await sameSession();
  assert.equal((await history()).filter(({ text }) => text === "Write-Output ('compact-' + 'first-key')").length, 1);

  await input.pressSequentially("$dirlumeCompactFixture = 'retained-session'");
  await input.press("Enter");
  await waitForScreen(/PS .*?>\s*$/);
  await input.press("F12");
  assert.equal(await compact(), 1);
  await sameSession();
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
}

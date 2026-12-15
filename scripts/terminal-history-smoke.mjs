import { editPaneAddress } from "./pane-address-smoke.mjs";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { pasteTerminal } from "./terminal-smoke-helpers.mjs";

export async function testTerminalHistory({ page, root, startDesktop, exitDesktop }) {
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("dirlume.command-history") ?? "[]"));
  const navigation = ({ text }) => /Set-Location -LiteralPath/.test(text);
  const entryKey = ({ text, date }) => JSON.stringify([text, date]);
  const priorNavigation = new Set((await stored()).filter(navigation).map(entryKey));
  const left = join(root, "history-left");
  const right = join(root, "history-right");
  for (const [side, path] of [["left", left], ["right", right]]) {
    await mkdir(path);
    const address = await editPaneAddress(page, side);
    await address.fill(path);
    await address.press("Enter");
    await page.getByRole("heading", { name: `history-${side}`, exact: true }).waitFor({ state: "attached" });
  }
  const terminal = () => page.getByRole("region", { name: "Terminal", exact: true });
  const toggleTerminal = () => page.getByRole("button", { name: "Toggle terminal", exact: true }).click();
  const closeTerminal = () => terminal().getByRole("button", { name: "Close terminal", exact: true });
  if (await closeTerminal().isVisible()) await closeTerminal().click();
  await toggleTerminal();
  await terminal().locator(".xterm-rows").waitFor();
  await page.waitForFunction(() => document.querySelector(".terminal-card:not([hidden]) .xterm-rows")
    ?.textContent?.trimEnd().endsWith("history-right>"));
  const terminalInput = () => terminal().locator(".xterm-helper-textarea");
  const run = async (line) => {
    await terminalInput().pressSequentially(line, { delay: 15 });
    await terminalInput().press("Enter");
  };
  const waitForCommand = (text, count = 1) => page.waitForFunction(({ text, count }) => {
    const history = JSON.parse(localStorage.getItem("dirlume.command-history") ?? "[]");
    return history.filter((item) => item.text === text).length >= count;
  }, { text, count });
  const direct = "Write-Output 'shared-history-direct'";
  await run(direct);
  try {
    await waitForCommand(direct);
  } catch (error) {
    const screen = await terminal().locator(".xterm-accessibility-tree").textContent();
    throw new Error(`PowerShell did not report the test command. Terminal: ${screen}`, { cause: error });
  }
  await run(direct);
  await waitForCommand(direct, 2);
  const failed = "throw 'shared-history-error'";
  await run(failed);
  await waitForCommand(failed);
  for (const line of ["if ($true) {", "Write-Output 'multiline-history'", "}"]) await run(line);
  const multiline = ["if ($true) {", "Write-Output 'multiline-history'", "}"].join("\n");
  await page.waitForFunction((expected) => JSON.parse(localStorage.getItem("dirlume.command-history") ?? "[]")
    .some(({ text }) => text.replaceAll("\r\n", "\n") === expected), multiline);

  const fromCompact = "Write-Output 'history-from-compact'";
  await toggleTerminal();
  await run(fromCompact);
  await waitForCommand(fromCompact);
  await page.waitForFunction(() => document.querySelector(".xterm-accessibility-tree")?.textContent?.includes("history-from-compact"));

  const secure = "Read-Host 'history-password-prompt' -AsSecureString | Out-Null";
  await run(secure);
  await page.waitForFunction(() => document.querySelector(".xterm-accessibility-tree")?.textContent?.includes("history-password-prompt:"));
  await run("disposable-history-password");
  await waitForCommand(secure);
  const waitForPowerShellPrompt = (after) => page.waitForFunction((after) => {
    const lines = Array.from(document.querySelectorAll(".terminal-card:not([hidden]) .xterm-rows > div"),
      (line) => line.textContent.trim()).filter(Boolean);
    return (!after || lines.includes(after)) && /^PS .+>$/.test(lines.at(-1) ?? "");
  }, after);
  await waitForPowerShellPrompt();
  await terminalInput().pressSequentially("Write-Output 'abandoned-draft'");
  await page.waitForFunction(() => document.querySelector(".terminal-card:not([hidden]) .xterm-rows")?.textContent.includes("abandoned-draft"));
  await terminalInput().press("Control+c");
  await waitForPowerShellPrompt();
  await run("Write-Output 'history-after-cancel'");
  await waitForCommand("Write-Output 'history-after-cancel'");
  const history = await stored();
  assert.equal(history.filter(({ text }) => text === fromCompact).length, 1);
  for (const pattern of [/abandoned-draft/, /disposable-history-password/]) {
    assert.equal(history.some(({ text }) => pattern.test(text)), false, `Unexpected command history entry matching ${pattern}`);
  }
  assert.ok(history.filter(navigation).every((entry) => priorNavigation.has(entryKey(entry))),
    "Pane changes during this check should not add internal navigation to command history.");
  assert.ok(history.find(({ text }) => text === direct).date > 0);
  await run("exit");
  await waitForCommand("exit");

  await page.evaluate(() => {
    const key = "dirlume.command-history";
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    localStorage.setItem(key, JSON.stringify([
      { text: "Write-Output 'DNS cache'", date: today.getTime() },
      { text: "ipconfig /flushdns", date: yesterday.getTime() },
      ...JSON.parse(localStorage.getItem(key) ?? "[]"),
      "ls legacy-entry",
    ]));
  });
  await closeTerminal().click();
  await exitDesktop(page);
  page = await startDesktop();
  await terminalInput().waitFor({ state: "attached" });
  await terminalInput().press("ArrowUp");
  await terminal().locator(".xterm-rows > div").filter({ hasText: /PS .*?> Write-Output 'DNS cache'/ }).waitFor();
  await terminalInput().press("ArrowDown");
  await terminalInput().press("Alt+F8");
  const historyDialog = page.getByRole("dialog", { name: "Command history", exact: true });
  const search = historyDialog.getByLabel("Search commands");
  await historyDialog.getByRole("region", { name: "Unknown date", exact: true }).waitFor();
  await search.fill("dns cache");
  const choices = historyDialog.locator(".command-history-group button");
  assert.deepEqual(await choices.allTextContents(), ["Write-Output 'DNS cache'", "ipconfig /flushdns"]);
  await search.fill("shared-history-direct");
  const entry = historyDialog.getByRole("button", { name: direct, exact: true });
  assert.equal(await entry.count(), 1);
  await entry.click();
  await page.waitForFunction(() => document.activeElement?.matches(".terminal-card[data-compact] .xterm-helper-textarea"));
  const priorRecalls = (await stored()).filter(({ text }) => text === direct).length;
  await terminalInput().press("Enter");
  await waitForCommand(direct, priorRecalls + 1);
  await waitForPowerShellPrompt();
  await terminalInput().press("Alt+F8");
  await search.fill("multiline-history");
  await historyDialog.getByRole("button", { name: /if \(\$true\) \{ Write-Output 'multiline-history' \}/ }).click();
  await page.waitForFunction((value) => document.querySelector(".terminal-card:not([hidden]) .xterm-rows")
    ?.textContent.includes(value), Buffer.from(multiline).toString("base64"));
  await terminalInput().press("Escape");
  await pasteTerminal(terminalInput(), "Write-Output 'shared-history-");
  const suggestion = page.getByRole("listbox", { name: "Command suggestions" }).getByRole("option", { name: /shared-history-direct/ });
  try {
    await suggestion.waitFor();
  } catch (error) {
    const text = await terminal().locator(".xterm-rows").textContent();
    throw new Error(`The persisted command was missing from autocomplete. Terminal: ${text}`, { cause: error });
  }
  await terminalInput().press("Escape");
  await suggestion.waitFor({ state: "hidden" });
  await terminalInput().press("Control+c");
  await waitForPowerShellPrompt();
  await page.locator(".pane.active .file-list").focus();
  console.log("Verified compact and expanded terminal history, repeats, failed commands, canceled input, restart, and topical filtering.");
  return page;
}

import assert from "node:assert/strict";

export async function testMcpTerminal({ page, call, data, source, target }) {
  const confirmation = page.getByRole("dialog", { name: "Confirm MCP request", exact: true });
  const terminal = page.getByRole("region", { name: "Terminal", exact: true });
  const windows = await page.evaluate(() => /Windows/.test(navigator.userAgent));
  const terminalInput = terminal.locator(".xterm-helper-textarea");

  for (const side of ["right", "left"]) {
    assert.deepEqual(await data("switch_pane", { side }), { active: side });
    assert.equal((await data("workspace")).active, side);
    assert.equal(await page.locator('.file-pane.active').getAttribute("data-pane-side"), side);
  }
  const closeTerminal = terminal.getByRole("button", { name: "Close terminal", exact: true });
  if (!await closeTerminal.isVisible()) await page.locator("#left-files").press("F12");
  await terminalInput.waitFor({ state: "attached" });
  const emit = (text) => windows ? "Write-Output '" + text + "'" : "printf '%s\\n' '" + text + "'";
  const textInTerminal = (expected) => page.waitForFunction((text) => document.querySelector(".terminal-card:not([hidden]) .xterm-rows")
    ?.textContent.includes(text), expected);
  await page.waitForFunction((path) => document.querySelector(".terminal-card:not([hidden]) .terminal-location")?.textContent === path, source);

  // A normal keyboard submission establishes that the shell is ready and
  // lets us distinguish retained output from MCP command output.
  const seed = windows ? "Write-Output ('interactive-' + 'session')" : "printf '%s%s\\n' interactive- session";
  await terminalInput.pressSequentially(seed);
  await terminalInput.press("Enter");
  await textInTerminal("interactive-session");
  const first = await data("read_terminal");
  assert.equal(first.kind, "local");
  assert.equal(first.directory, source);
  assert.match(first.text, /interactive-session/);
  assert.ok(first.sessionId);

  const silent = "mcp-must-not-run";
  const command = emit(silent);
  async function review(command, directory = source) {
    const response = call("run_terminal_command", { command });
    await Promise.race([
      confirmation.waitFor(),
      response.then((reply) => { throw new Error(reply.error?.message ?? reply.result.content[0].text); }),
    ]);
    assert.equal(await confirmation.getByLabel("Terminal command").textContent(), command);
    assert.equal(await confirmation.getByText(directory, { exact: true }).count(), 1);
    assert.equal(await confirmation.getByText(new RegExp("#" + first.sessionId + "$")).count(), 1);
    return { response };
  }

  assert.ok((await call("run_terminal_command", { command, approved: true })).error);
  assert.match((await call("run_terminal_command", { command: "echo\u001bblocked" })).result.content[0].text, /control/);
  for (const dismiss of [
    () => confirmation.getByRole("button", { name: "Cancel", exact: true }).click(),
    () => page.keyboard.press("Escape"),
  ]) {
    const { response } = await review(command);
    await dismiss();
    assert.match((await response).result.content[0].text, /declined/);
    await confirmation.waitFor({ state: "hidden" });
    assert.ok(!(await data("read_terminal")).text.includes(silent));
  }

  const denied = async () => {
    await page.locator("#left-files").press("F7");
    const modal = page.getByRole("dialog", { name: "New folder", exact: true });
    await modal.waitFor();
    const rejected = await call("run_terminal_command", { command });
    assert.match(rejected.result.content[0].text, /Close the current dialog/);
    assert.equal(await confirmation.count(), 0);
    await page.keyboard.press("Escape");
    await modal.waitFor({ state: "hidden" });
  };
  await denied();

  const resultFor = async (command) => {
    const { response } = await review(command);
    await confirmation.getByRole("button", { name: "Run command", exact: true }).click();
    const result = await response;
    assert.equal(result.result.isError, undefined, result.result.content[0].text);
    await confirmation.waitFor({ state: "hidden" });
    return JSON.parse(result.result.content[0].text);
  };

  const success = await resultFor(windows ? "1..75 | ForEach-Object { 'mcp-output-' + $_ }" :
    "for i in $(seq 1 75); do printf 'mcp-output-%s\\n' \"$i\"; done");
  assert.equal(success.status, "success");
  assert.match(success.output, /\bmcp-output-1\r?\n/);
  assert.match(success.output, /\bmcp-output-75\b/);
  assert.doesNotMatch(success.output, /interactive-session/);
  await textInTerminal("mcp-output-75");
  const retained = await data("read_terminal");
  assert.equal(retained.sessionId, first.sessionId);
  assert.match(retained.text, /mcp-output-1\n/);

  const failed = await resultFor(windows ? "Write-Output 'mcp-error-output'\nthrow 'mcp-terminal-error'" :
    "printf 'mcp-error-output\\n'\nfalse");
  assert.equal(failed.status, "error");
  assert.match(failed.output, /mcp-error-output/);
  if (!windows) assert.equal(failed.exitCode, 1);

  const short = await resultFor(emit("mcp-short-output"));
  assert.equal(short.status, "success");
  assert.match(short.output, /mcp-short-output/);

  const pending = await review(command);
  const quoted = "'" + target.replace(/'/g, windows ? "''" : "'\\''") + "'";
  await page.evaluate(({ id, line }) => window.__TAURI_INTERNALS__.invoke("write_terminal", { id, data: line + "\r" }),
    { id: first.sessionId, line: windows ? "Set-Location -LiteralPath " + quoted : "cd -- " + quoted });
  await page.waitForFunction((path) => document.querySelector(".terminal-card:not([hidden]) .terminal-location")?.textContent === path, target);
  await confirmation.getByRole("button", { name: "Run command", exact: true }).click();
  const stale = await pending.response;
  assert.equal(stale.result.isError, true);
  assert.match(stale.result.content[0].text, /Terminal session or working directory changed/);
  assert.ok(!(await data("read_terminal")).text.includes(silent));
  await closeTerminal.click();
  await data("navigate_pane", { side: "left", path: source });
  console.log("Verified native MCP pane switching, retained Terminal scrollback, exact one-use approval, successful and failed commands, and rejection after a directory change.");
}

import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { openCommandTools } from "./menu-header-smoke.mjs";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 }, colorScheme: "light" });
  page.setDefaultTimeout(8000);
  await page.route("http://dirlume.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
  });
  await page.addInitScript(() => {
    const root = /Windows/i.test(navigator.userAgent) ? "C:\\fixture" : "/fixture";
    const row = (name, value, source, kind = "literal") => ({ name, value, source, kind, overriddenBy: null });
    window.environment = {
      user: { VALUE: row("VALUE", "private user text", "HKCU"), PATH: row("PATH", "%USERPROFILE%\\bin", "HKCU", "expandable"),
        PROFILE: { ...row("PROFILE", "profile value", "env/" + "very-long-path/".repeat(24)), overriddenBy: "local override" },
        RENAME_SOURCE: row("RENAME_SOURCE", " %USERPROFILE%\\bin\n next line ", "HKCU", "expandable"),
        MOVE_OK: row("MOVE_OK", "first line\nsecond line", "HKCU"),
        MOVE_DENIED: row("MOVE_DENIED", "", "HKCU"),
        EXPORT_ONE: { ...row("EXPORT_ONE", " %USERPROFILE%\\one\nnext line ", "HKCU", "expandable"), overriddenBy: "fixture overlay" },
        EXPORT_TWO: row("EXPORT_TWO", "", "HKCU"),
        "0_TEST": row("0_TEST", "zero value", "Fixture definition"), "2_TEST": row("2_TEST", "two value", "Fixture definition") },
      system: { PATH: row("PATH", "system path", "HKLM", "expandable"),
        COPY_SINGLE: row("COPY_SINGLE", "one", "HKLM"),
        COPY_BATCH_FIRST: row("COPY_BATCH_FIRST", "first", "HKLM"),
        COPY_BATCH_SECOND: row("COPY_BATCH_SECOND", "second", "HKLM"),
        ["COPY_NARROW_" + "LONG".repeat(24)]: row("COPY_NARROW_" + "LONG".repeat(24), "two", "HKLM") },
      process: { VALUE: row("VALUE", "inherited value", "Dirlume process"), PROMPT: row("PROMPT", "prompt value", "Dirlume process") },
    };
    window.environmentExports = {};
    window.environmentExportReadOnly = [];
    const exportSessions = new Map();
    window.environmentClipboard = "";
    const locationKey = (location) => location.replaceAll("\\", "/");
    const exportKey = (directory, name) => locationKey(directory) + "/" + name;
    const file = { name: "note.txt", directory: false, link: false, hidden: false, size: 7, modified: null };
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (command, args = {}) => {
        if (command === "locations") return [{ label: "Home", path: root }, { label: "Downloads", path: root + "/other" }];
        if (command === "list_directory") {
          const directory = locationKey(args.path);
          const exports = Object.entries(window.environmentExports).filter(([path]) => path.slice(0, path.lastIndexOf("/")) === directory)
            .map(([path, text]) => ({ ...file, name: path.slice(path.lastIndexOf("/") + 1), size: text.length }));
          return { path: args.path, parent: null, entries: [file, ...exports], omitted: 0 };
        }
        if (command === "file_icons") return [null];
        if (command === "copy_path") { window.environmentClipboard = args.path; return null; }
        if (command === "clipboard_text") return window.environmentClipboard;
        if (command === "begin_transfer") {
          exportSessions.set(args.id, { cancelled: false, remembered: [], answer: null });
          return;
        }
        if (command === "cancel_transfer" || command === "finish_transfer") {
          const session = exportSessions.get(args.id);
          if (session) {
            session.cancelled = true;
            session.answer?.("cancel");
          }
          if (command === "finish_transfer") exportSessions.delete(args.id);
          return;
        }
        if (command === "resolve_transfer") {
          const session = exportSessions.get(args.id);
          if (args.decision === "overwrite_all") session.remembered = ["overwrite", "overwrite"];
          else if (args.remember) session.remembered[session.readOnly ? 1 : 0] = args.decision;
          session.answer(args.decision);
          session.answer = null;
          return;
        }
        if (command === "export_environment_file") {
          const name = args.variable + ".json";
          const path = exportKey(args.directory, name);
          const session = exportSessions.get(args.id);
          if (window.failEnvironmentExport === args.variable) throw "Fixture write error.";
          if (Object.hasOwn(window.environmentExports, path)) {
            const readOnly = window.environmentExportReadOnly.includes(name);
            session.readOnly = readOnly;
            const answer = session.remembered[readOnly ? 1 : 0] ?? await new Promise((resolve) => {
              session.answer = resolve;
              args.output.onmessage({ kind: "conflict", conflict: { path, directory: false, readOnly, confirmReadOnly: readOnly,
                replaceable: true, allowRemember: true, incoming: { directory: false, size: args.text.length, modified: null },
                existing: { directory: false, size: window.environmentExports[path].length, modified: null } } });
            });
            if (answer === "skip") return false;
          }
          if (session.cancelled) throw "Transfer canceled.";
          window.environmentExports[path] = args.text;
          return true;
        }
        if (command === "read_environment_export") return window.environmentExports[exportKey(args.directory, args.name)] ?? "ordinary file";
        if (command === "remove_environment_export") {
          const path = exportKey(args.directory, args.name);
          if (window.environmentExports[path] !== args.expected) throw "The export file changed after review.";
          delete window.environmentExports[path];
          return null;
        }
        const table = window.environment[args.scope];
        if (command === "environment_scope") return {
          rows: Object.values(table).map(({ name, source, overriddenBy }) => ({ name, source, overriddenBy })),
          info: { target: args.scope === "user" ? "HKCU" : "HKLM", activation: "Fixture session", expandable: args.scope !== "process" },
        };
        if (command === "environment_value") {
          const value = structuredClone(table[args.name] ?? null);
          if (window.holdEnvironmentValue) {
            return new Promise((resolve) => { window.finishEnvironmentValue = () => resolve(value); });
          }
          return value;
        }
        if (command === "save_environment" && window.failEnvironmentWrite) throw new Error("Fixture save error");
        if (command === "save_environment" && window.holdEnvironmentCopy) {
          window.copyRequests = (window.copyRequests ?? 0) + 1;
          await window.holdEnvironmentCopy;
        }
        if (command === "delete_environment") {
          if (window.denyEnvironmentDelete || args.scope === "process") return "denied";
          const expected = args.expected;
          if (JSON.stringify(table[expected.name]) !== JSON.stringify(expected)) return "conflict";
          delete table[expected.name];
          return "saved";
        }
        if (command === "delete_environment_definitions") return { integration: null, outcomes: args.expected.map(({ scope, ...expected }) => {
          const name = expected.name;
          if (window.denyEnvironmentDelete) return { name, result: "denied" };
          if (JSON.stringify(table[name]) !== JSON.stringify(expected)) return { name, result: "conflict" };
          delete table[name];
          return { name, result: "saved" };
        }) };
        if (command === "rename_environment") {
          if (window.denyEnvironmentRename || args.scope === "process") return "denied";
          const { name, expected } = args;
          if (!name || /[=\0]/.test(name)) return "invalid";
          const containsName = Object.keys(table).some((current) => /Windows/i.test(navigator.userAgent)
            ? current.toLowerCase() === name.toLowerCase() : current === name);
          if (containsName || JSON.stringify(table[expected.name]) !== JSON.stringify(expected)) return "conflict";
          table[name] = { ...table[expected.name], name };
          delete table[expected.name];
          return "saved";
        }
        if (command === "save_environment") return { outcomes: args.edits.map((edit) => {
          const current = table[edit.name] ?? null;
          if (JSON.stringify(current) !== JSON.stringify(edit.expected)) return { name: edit.name, result: "conflict" };
          if (args.scope === "system" && edit.name === "VALUE" || edit.name === window.failEnvironmentMoveName) {
            return { name: edit.name, result: "denied" };
          }
          if (edit.name === "PATH" && current && !edit.replacePath) return { name: edit.name, result: "invalid" };
          table[edit.name] = row(edit.name, edit.value, args.scope === "user" ? "HKCU" : "HKLM", edit.kind);
          return { name: edit.name, result: "saved" };
        }) };
        return null;
      },
    };
  });
  const button = (scope, name) => scope.getByRole("button", { name, exact: true });
  const dialog = (name) => page.getByRole("dialog", { name, exact: true });
  async function enter(side, scope) {
    const files = page.locator("#" + side + "-files");
    await files.getByRole("option", { name: /^note\.txt/ }).click();
    const commands = await openCommandTools(page);
    await commands.getByRole("menuitemradio", { name: "Environment variables", exact: true }).click();
    const root = page.locator(".environment-" + side);
    const scopes = root.getByRole("listbox", { name: "Environment variables", exact: true });
    assert.equal(await scopes.getByRole("option").first().getAttribute("aria-label"), "..");
    assert.equal(await button(root, "Back to files").count(), 0);
    await scopes.getByRole("option", { name: scope, exact: true }).click();
    await scopes.press("Enter");
    await root.getByRole("listbox", { name: scope }).waitFor();
    assert.equal(await button(root, "Back to files").count(), 0);
    return root;
  }
  async function leaveScope(pane) {
    const side = await pane.getAttribute("data-pane-side");
    await button(pane, "Parent folder").click();
    await pane.getByRole("listbox", { name: "Environment variables", exact: true }).waitFor();
    await button(pane, "Parent folder").click();
    await page.waitForFunction((side) => document.activeElement?.id === side + "-files", side);
  }
  await page.goto("http://dirlume.test/");
  const platformModifier = await page.evaluate(() => /Mac/i.test(navigator.userAgent) ? "Meta" : "Control");
  const swap = `${platformModifier}+u`;
  const leftFiles = page.locator("#left-files");
  await leftFiles.getByRole("option", { name: /^note\.txt/ }).waitFor();
  await button(page.locator("#left-pane"), "Filter folder").click();
  const fileFilter = page.locator("#left-pane").getByRole("textbox", { name: "Filter left folder", exact: true });
  await fileFilter.fill("note");
  const left = await enter("left", "User variables");
  const leftList = page.locator("#left-environment");
  assert.equal(await left.getByText("private user text").count(), 0);
  const variable = (scope, name) => scope.locator(`.file-row[data-tooltip="${name}"]`);
  const selected = (scope) => scope.locator('.file-row[data-current="true"]');
  const quick = (scope) => scope.getByRole("textbox", { name: "Quick search", exact: true });
  const leftFilter = left.getByRole("textbox", { name: "Filter left folder", exact: true });
  await page.setViewportSize({ width: 630, height: 560 });
  const columns = await left.evaluate((pane) => {
    const headers = [...pane.querySelectorAll(".file-columns .file-column")];
    const cells = [...pane.querySelector('.file-row[data-tooltip="PROFILE"]').children];
    return {
      columns: headers.map((header) => header.querySelector("button").textContent),
      aligned: headers.every((header, index) => Math.abs(header.getBoundingClientRect().left - cells[index].getBoundingClientRect().left) < 2),
      clipped: cells[1].scrollWidth > cells[1].clientWidth && getComputedStyle(cells[1]).textOverflow === "ellipsis",
      source: cells[1].textContent,
    };
  });
  assert.deepEqual(columns.columns, ["Variable name", "Definition source"]);
  assert.ok(columns.aligned && columns.clipped);
  assert.match(columns.source, /env\/very-long-path.+Overridden by local override/);
  await page.setViewportSize({ width: 1100, height: 760 });
  await variable(left, "VALUE").click();
  await leftList.press("Control+q");
  const preview = page.locator(".quick-view-right");
  const previewText = preview.locator("pre");
  await previewText.getByText("private user text", { exact: true }).waitFor();
  assert.equal(await preview.locator("textarea, [contenteditable]").count(), 0);
  await variable(left, "PROFILE").click();
  await previewText.getByText("profile value", { exact: true }).waitFor();
  await leftList.press("Control+q");
  await preview.waitFor({ state: "hidden" });
  await button(left, "Filter folder").click();
  await leftFilter.fill("P");
  assert.equal(await leftList.getByRole("option").first().getAttribute("aria-label"), "..");
  await button(left, "Variable name").click();
  assert.equal(await leftList.getByRole("option").first().getAttribute("aria-label"), "..");
  await button(left, "Variable name").click();
  const filtered = await left.getByRole("option").count();
  await leftList.press("Alt+p");
  assert.equal((await quick(left).inputValue()).toLowerCase(), "p");
  await quick(left).fill("pr");
  await variable(left, "PROFILE").and(selected(left)).waitFor();
  await quick(left).fill("p");
  await quick(left).press("ArrowDown");
  await variable(left, "PATH").and(selected(left)).waitFor();
  await quick(left).press("ArrowUp");
  await variable(left, "PROFILE").and(selected(left)).waitFor();
  assert.equal(await leftFilter.inputValue(), "P");
  assert.equal(await left.getByRole("option").count(), filtered);
  assert.equal(await leftList.getAttribute("aria-activedescendant"), await selected(left).getAttribute("id"));
  await quick(left).press("Enter");
  const profile = dialog("Inspect environment variable");
  assert.equal(await profile.getByLabel("Variable name").inputValue(), "PROFILE");
  await profile.getByText("env/" + "very-long-path/".repeat(24), { exact: true }).waitFor();
  await button(profile, "Close").click();
  await leftList.press("Alt+p");
  await quick(left).press("Escape");
  assert.ok(await leftList.evaluate((list) => document.activeElement === list && list.matches(":focus-visible")));
  await leftFilter.fill("");
  for (const digit of ["0", "2"]) {
    await leftList.press(`Alt+${digit}`);
    assert.equal(await quick(left).inputValue(), digit);
    await variable(left, `${digit}_TEST`).and(selected(left)).waitFor();
    await quick(left).press("Escape");
  }
  await leftList.press("Alt+9");
  await left.getByRole("status").getByText("No match", { exact: true }).waitFor();
  assert.equal(await selected(left).getAttribute("data-tooltip"), "2_TEST");
  await quick(left).press("Escape");
  await leftList.dispatchEvent("keydown", { key: "º", code: "Digit0", altKey: true });
  assert.equal(await quick(left).inputValue(), "0");
  await quick(left).press("Enter");
  const digitInspect = dialog("Inspect environment variable");
  assert.equal(await digitInspect.getByLabel("Variable name").inputValue(), "0_TEST");
  await button(digitInspect, "Close").click();

  await left.getByRole("option", { name: /^VALUE/ }).click();
  await leftList.press("F3");
  const inspect = dialog("Inspect environment variable");
  assert.equal(await inspect.getByRole("textbox", { name: "Value", exact: true }).inputValue(), "private user text");
  assert.ok(await inspect.getByRole("textbox", { name: "Value", exact: true }).evaluate((field) => field.readOnly));
  assert.equal(await button(inspect, "Save").count(), 0);
  await button(inspect, "Close").click();
  await page.evaluate(() => {
    window.environment.user.VALUE.overriddenBy = "override/" + "long-definition".repeat(20);
    window.holdEnvironmentValue = true;
  });
  await leftList.press("F4");
  const edit = dialog("Edit environment variable");
  const editName = edit.getByRole("textbox", { name: "Variable name", exact: true });
  const editValue = edit.getByRole("textbox", { name: "Value", exact: true });
  await edit.getByRole("status").getByText("Loading environment variable…").waitFor();
  assert.ok(await editName.evaluate((field) => field.readOnly));
  assert.ok(await button(edit, "Save").isDisabled());
  await page.waitForFunction(() => window.finishEnvironmentValue);
  await page.evaluate(() => { window.holdEnvironmentValue = false; window.finishEnvironmentValue(); });
  await editValue.waitFor();
  assert.ok(await editValue.evaluate((field) => field.matches(":focus-visible")));
  const editorLayout = () => edit.evaluate((dialog) => {
    const form = dialog.querySelector("form");
    const [name, type, value] = form.querySelectorAll("label.field");
    const a = name.getBoundingClientRect();
    const b = type.getBoundingClientRect();
    const v = value.getBoundingClientRect();
    const bar = dialog.querySelector("footer").getBoundingClientRect();
    const edge = form.getBoundingClientRect();
    return {
      stacked: b.top >= a.bottom,
      padding: a.left - edge.left,
      fullWidth: Math.abs(v.width - (form.clientWidth - 32)) < 2,
      detailsBelow: form.querySelector(".environment-source").getBoundingClientRect().top >= v.bottom,
      bodyScrolls: form.scrollHeight > form.clientHeight,
      footerFits: bar.bottom <= dialog.getBoundingClientRect().bottom,
      horizontalOverflow: form.scrollWidth > form.clientWidth,
    };
  });
  const wide = await editorLayout();
  assert.equal(wide.stacked, false);
  assert.equal(wide.padding, 16);
  assert.ok(wide.fullWidth && wide.detailsBelow && wide.footerFits && !wide.horizontalOverflow);
  await edit.getByText("Overridden by", { exact: true }).waitFor();
  await edit.getByText("Fixture session", { exact: true }).waitFor();
  assert.ok(await button(edit, "Save").evaluate((button) => button.classList.contains("primary")));
  await page.emulateMedia({ colorScheme: "dark" });
  await page.locator('html[data-theme="dark"]').waitFor();
  await page.setViewportSize({ width: 350, height: 350 });
  const narrow = await editorLayout();
  assert.ok(narrow.stacked && narrow.fullWidth && narrow.bodyScrolls && narrow.footerFits && !narrow.horizontalOverflow, JSON.stringify(narrow));
  await editValue.press("Shift+Tab");
  assert.ok(await edit.getByLabel("Value type").evaluate((field) => field === document.activeElement));
  await page.setViewportSize({ width: 1100, height: 760 });
  await editValue.fill("new draft");
  const initialSize = await edit.boundingBox();
  const initialValue = await editValue.boundingBox();
  const corner = await edit.locator('[data-resize-edge="se"]').boundingBox();
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
  await page.mouse.down();
  await page.mouse.move(corner.x + corner.width / 2 + 55, corner.y + corner.height / 2 + 70, { steps: 5 });
  await page.mouse.up();
  const resized = await edit.boundingBox();
  const resizedValue = await editValue.boundingBox();
  assert.ok(resized.width > initialSize.width && resized.height > initialSize.height);
  assert.ok(resizedValue.width > initialValue.width && resizedValue.height > initialValue.height);
  assert.equal(await editValue.inputValue(), "new draft");
  assert.ok((await editorLayout()).footerFits);
  await page.evaluate(() => { window.failEnvironmentWrite = true; });
  await button(edit, "Save").click();
  await edit.getByRole("alert").getByText("Could not save the environment variable.").waitFor();
  assert.equal(await editValue.inputValue(), "new draft");
  await page.evaluate(() => { window.failEnvironmentWrite = false; });
  await page.evaluate(() => { window.environment.user.VALUE.value = "external change"; });
  await button(edit, "Save").click();
  await edit.getByRole("alert").getByText("Changed since review").waitFor();
  assert.equal(await editValue.inputValue(), "new draft");
  await button(edit, "Use current definition for review").click();
  await button(edit, "Save").click();
  await edit.waitFor({ state: "hidden" });
  const actionAppearance = (action) => action.evaluate((node) => {
    const { backgroundColor, opacity } = getComputedStyle(node);
    return { backgroundColor, opacity };
  });
  for (const [theme, name, value] of [["light", "EMPTY_VALUE", ""], ["dark", "NEW_VALUE", "é with whitespace "]]) {
    await page.emulateMedia({ colorScheme: theme });
    await page.locator(`html[data-theme="${theme}"]`).waitFor();
    await page.mouse.move(2, 2);
    await leftList.press("Shift+F4");
    const create = dialog("New environment variable");
    const createName = create.getByLabel("Variable name");
    const createValue = create.getByRole("textbox", { name: "Value", exact: true });
    const save = button(create, "Save");
    await page.waitForFunction(() => document.activeElement?.matches('.environment-form input[data-initial-focus]:focus-visible'));
    assert.equal(await save.isDisabled(), true);
    const inactive = await actionAppearance(save);
    assert.ok(Number(inactive.opacity) < 1);
    await createName.press("Enter");
    assert.equal(await create.isVisible(), true);

    await createName.fill(name);
    assert.equal(await save.isEnabled(), true);
    const active = await actionAppearance(save);
    assert.equal(active.opacity, "1");
    assert.notEqual(active.backgroundColor, inactive.backgroundColor);
    assert.notEqual(active.backgroundColor, (await actionAppearance(button(create, "Cancel"))).backgroundColor);
    if (value) await createValue.fill(value);
    assert.equal(await save.isEnabled(), true);
    assert.deepEqual(await actionAppearance(save), active);
    await createName.clear();
    assert.equal(await save.isDisabled(), true);
    assert.deepEqual(await actionAppearance(save), inactive);
    await createName.fill(name);
    if (theme === "light") await save.press("Enter");
    else await save.click();
    await left.getByRole("option", { name: new RegExp(`^${name}`) }).waitFor();
    assert.equal(await page.evaluate((name) => window.environment.user[name].value, name), value);
  }
  const deleteVariable = dialog("Delete environment variable");
  const focusVariable = async (name) => {
    await variable(left, name).click();
    await leftList.focus();
  };
  for (const [key, dismissal] of [["F8", "Escape"], ["Shift+Delete", "Cancel"], ["Delete", "Escape"]]) {
    await focusVariable("EMPTY_VALUE");
    await leftList.press(key);
    await deleteVariable.getByText("Permanently delete the saved definition of EMPTY_VALUE?").waitFor();
    await deleteVariable.getByText("User variables", { exact: true }).waitFor();
    assert.equal(await button(deleteVariable, "Cancel").evaluate((node) => node === document.activeElement), true);
    if (dismissal === "Escape") await deleteVariable.press("Escape");
    else await button(deleteVariable, "Cancel").click();
    await deleteVariable.waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => window.environment.user.EMPTY_VALUE.value), "");
  }

  const variableMenu = page.getByRole("menu", { name: "Environment variables", exact: true });
  await variable(left, "PROFILE").click({ button: "right" });
  await variableMenu.waitFor();
  assert.equal(await variableMenu.getByRole("menuitem", { name: "Delete", exact: true }).count(), 0);
  await variableMenu.press("Escape");
  await focusVariable("PROFILE");
  await leftList.press("F8");
  assert.equal(await deleteVariable.count(), 0);

  await variable(left, "EMPTY_VALUE").click({ button: "right" });
  await variableMenu.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await deleteVariable.waitFor();
  await page.evaluate(() => { window.environment.user.EMPTY_VALUE.value = "changed after review"; });
  await button(deleteVariable, "Delete").click();
  await deleteVariable.getByRole("alert").getByText("Changed since review").waitFor();
  await button(deleteVariable, "Cancel").click();
  assert.equal(await page.evaluate(() => window.environment.user.EMPTY_VALUE.value), "changed after review");
  await focusVariable("EMPTY_VALUE");
  await leftList.press("F8");
  await deleteVariable.waitFor();
  await page.evaluate(() => { window.denyEnvironmentDelete = true; });
  await button(deleteVariable, "Delete").click();
  await deleteVariable.getByRole("alert").getByText("Authorization declined or access denied").waitFor();
  assert.equal(await page.evaluate(() => window.environment.user.EMPTY_VALUE.value), "changed after review");
  await page.evaluate(() => { window.denyEnvironmentDelete = false; });
  await button(deleteVariable, "Delete").click();
  await deleteVariable.waitFor({ state: "hidden" });
  await variable(left, "EMPTY_VALUE").waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => window.environment.user.NEW_VALUE.value), "é with whitespace ");
  await leftList.press("Home");
  await leftList.press("Delete");
  assert.equal(await deleteVariable.count(), 0);

  const renameVariable = dialog("Rename environment variable");
  const renameName = renameVariable.getByRole("textbox", { name: "Variable name", exact: true });
  const renameSubmit = button(renameVariable, "Rename");
  const rightUser = await enter("right", "User variables");
  await focusVariable("PROFILE");
  await leftList.press("F6");
  assert.equal(await renameVariable.count(), 0);
  await focusVariable("RENAME_SOURCE");
  await leftList.press("F6");
  await renameName.waitFor();
  assert.equal(await renameName.inputValue(), "RENAME_SOURCE");
  assert.equal(await renameSubmit.isDisabled(), true);
  await renameName.fill("RENAMED");
  await button(renameVariable, "Cancel").click();
  await variable(left, "RENAME_SOURCE").waitFor();
  await focusVariable("RENAME_SOURCE");
  await leftList.press("F6");
  for (const [name, error] of [
    ["BAD=NAME", "Invalid name or value"],
    ["VALUE", "The saved definition changed or the new name is already in use."],
  ]) {
    await renameName.fill(name);
    await renameSubmit.click();
    await renameVariable.getByRole("alert").getByText(error).waitFor();
    assert.equal(await page.evaluate(() => window.environment.user.RENAME_SOURCE.kind), "expandable");
  }
  await page.evaluate(() => { window.denyEnvironmentRename = true; });
  await renameName.fill("RENAMED");
  await renameSubmit.click();
  await renameVariable.getByRole("alert").getByText("Authorization declined or access denied").waitFor();
  assert.equal(await page.evaluate(() => window.environment.user.RENAME_SOURCE.kind), "expandable");
  await page.evaluate(() => { window.denyEnvironmentRename = false; });
  await renameSubmit.click();
  await renameVariable.waitFor({ state: "hidden" });
  await variable(left, "RENAME_SOURCE").waitFor({ state: "detached" });
  await variable(left, "RENAMED").and(selected(left)).waitFor();
  assert.deepEqual(await page.evaluate(() => window.environment.user.RENAMED), {
    name: "RENAMED", value: " %USERPROFILE%\\bin\n next line ", source: "HKCU", kind: "expandable", overriddenBy: null,
  });
  await leaveScope(rightUser);

  await left.getByRole("option", { name: /^PATH/ }).click();
  await leftList.press("F4");
  await edit.getByRole("checkbox", { name: "Replace the entire destination PATH definition." }).waitFor();
  assert.ok(await button(edit, "Save").isDisabled());
  await edit.getByRole("checkbox", { name: "Replace the entire destination PATH definition." }).check();
  assert.ok(await button(edit, "Save").isEnabled());
  await button(edit, "Cancel").click();

  const filter = leftFilter;
  await filter.fill("NEW_VALUE");
  await left.getByRole("option", { name: /^NEW_VALUE/ }).click();
  await filter.press(swap);
  const moved = page.locator(".environment-right");
  await moved.getByRole("option", { name: /^NEW_VALUE/, selected: true }).waitFor();
  assert.equal(await moved.getByRole("textbox", { name: "Filter right folder" }).inputValue(), "NEW_VALUE");
  assert.equal(await page.locator("#left-files").isVisible(), true);
  await moved.getByRole("textbox", { name: "Filter right folder" }).press(swap);
  await filter.fill("");

  const right = await enter("right", "System variables");
  const rightList = page.locator("#right-environment");
  const beforeRight = await selected(left).getAttribute("data-tooltip");
  await rightList.press("Alt+p");
  await variable(right, "PATH").and(selected(right)).waitFor();
  await quick(right).press("Escape");
  await rightList.press("Alt+2");
  await right.getByRole("status").getByText("No match", { exact: true }).waitFor();
  assert.equal(await quick(right).inputValue(), "2");
  assert.equal(await selected(left).getAttribute("data-tooltip"), beforeRight);
  await quick(right).press("Escape");
  await left.getByRole("option", { name: /^VALUE/ }).click();
  await leftList.press("Insert");
  await left.getByRole("option", { name: /^PATH/ }).click();
  await leftList.press("Insert");
  await left.getByRole("option", { name: /^PROFILE/ }).click();
  await leftList.press("Insert");
  await left.getByRole("option", { name: /^PATH/ }).click();
  await leftList.press(swap);
  await variable(page.locator(".environment-right"), "PATH").and(selected(page.locator(".environment-right"))).waitFor();
  await page.locator(".environment-left").getByRole("listbox", { name: "System variables" }).waitFor();
  await page.locator("#right-environment").press(swap);
  await leftList.press("F5");
  const copy = dialog("Copy environment variables");
  const path = copy.locator("li").filter({ hasText: "PATH" });
  const skipped = copy.locator("li").filter({ hasText: "PROFILE" });
  const conflictChoice = path.getByLabel("Action for PATH");
  await conflictChoice.waitFor();
  assert.ok(await button(copy, "Copy").isDisabled());
  for (let tab = 0; tab < 10 && !(await conflictChoice.evaluate((element) => element === document.activeElement)); tab++) {
    await page.keyboard.press("Tab");
  }
  assert.ok(await conflictChoice.evaluate((element) => element === document.activeElement));
  await skipped.getByRole("checkbox", { name: "Copy", exact: true }).uncheck();
  await conflictChoice.selectOption("replace");
  assert.equal(await button(copy, "Copy").last().isDisabled(), true);
  await path.getByText("Inspect values", { exact: true }).click();
  assert.equal(await path.getByRole("textbox", { name: "Source value", exact: true }).inputValue(), "%USERPROFILE%\\bin");
  assert.equal(await path.getByRole("textbox", { name: "Destination value", exact: true }).inputValue(), "system path");
  await path.getByRole("checkbox", { name: "Replace the entire destination PATH definition." }).check();
  await button(copy, "Copy").last().click();
  await path.getByText("Copied", { exact: true }).waitFor();
  await skipped.getByText("Skipped", { exact: true }).waitFor();
  await copy.getByText("Authorization declined or access denied").waitFor();
  const state = await page.evaluate(() => window.environment.system);
  assert.equal(state.PATH.value, "%USERPROFILE%\\bin");
  assert.equal(state.PATH.kind, "expandable");
  assert.equal(state.VALUE, undefined);
  await button(copy, "Close").click();

  await leftList.press("Space");
  for (const [theme, names, viewport] of [
    ["light", ["COPY_SINGLE"], { width: 1100, height: 760 }],
    ["dark", ["COPY_NARROW_" + "LONG".repeat(24)], { width: 380, height: 430 }],
    ["light", ["COPY_BATCH_FIRST", "COPY_BATCH_SECOND"], { width: 1100, height: 760 }],
  ]) {
    await page.emulateMedia({ colorScheme: theme });
    await page.setViewportSize(viewport);
    await page.locator(`html[data-theme="${theme}"]`).waitFor();
    for (const name of names) {
      await variable(right, name).click();
      if (names.length > 1) await rightList.press("Insert");
    }
    await rightList.press("F5");
    const confirmCopy = button(copy, "Copy");
    const focusedCopy = confirmCopy.and(copy.locator(":focus"));
    await focusedCopy.waitFor();
    assert.ok(await focusedCopy.evaluate((element) => {
      const style = getComputedStyle(element);
      return style.outlineStyle === "solid" && Number.parseFloat(style.outlineWidth) >= 2;
    }));
    await copy.getByText("System variables → User variables").waitFor();
    for (const name of names) await copy.getByText(name, { exact: true }).waitFor();
    assert.ok((await copy.boundingBox()).width <= Math.min(names.length > 1 ? 720 : 520, viewport.width - 36));
    const direction = await copy.locator(".environment-transfer-direction").boundingBox();
    const heading = await copy.getByRole("heading").boundingBox();
    assert.equal(direction.x, heading.x);
    assert.equal(await copy.locator(".environment-transfer").evaluate((body) => body.scrollWidth <= body.clientWidth), true);
    await page.evaluate(() => {
      window.copyRequests = 0;
      window.holdEnvironmentCopy = new Promise((release) => { window.finishEnvironmentCopy = release; });
    });
    await page.keyboard.press("Enter");
    await copy.getByRole("progressbar", { name: "Copying…" }).waitFor();
    assert.ok(await confirmCopy.isDisabled());
    await page.evaluate(() => { window.finishEnvironmentCopy(); delete window.holdEnvironmentCopy; });
    await copy.waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => window.copyRequests), 1);
    for (const name of names) await variable(left, name).waitFor();
    await rightList.press("Space");
  }
  await page.setViewportSize({ width: 1100, height: 760 });
  await focusVariable("NEW_VALUE");
  await leftList.press(`${platformModifier}+c`);
  await page.waitForFunction(() => JSON.parse(window.environmentClipboard || "{}").variables?.[0]?.name === "NEW_VALUE");
  const paste = dialog("Paste environment variables");
  await rightList.press(`${platformModifier}+v`);
  await button(paste, "Paste").click();
  await paste.getByText("Imported", { exact: true }).waitFor();
  await button(paste, "Close").click();
  await variable(right, "NEW_VALUE").waitFor();
  assert.equal(await page.evaluate(() => window.environment.user.NEW_VALUE.value), "é with whitespace ");

  for (const name of ["MOVE_OK", "MOVE_DENIED"]) {
    await focusVariable(name);
    await leftList.press("Insert");
  }
  await leftList.press(`${platformModifier}+c`);
  await page.waitForFunction(() => JSON.parse(window.environmentClipboard).variables?.length === 2);
  await rightList.getByRole("option", { name: "..", exact: true }).click();
  await rightList.press("Enter");
  await rightList.getByRole("option", { name: "System variables", exact: true }).click();
  await rightList.press("Enter");
  await rightList.press(`${platformModifier}+v`);
  await button(paste, "Paste").click();
  await paste.getByText("Imported", { exact: true }).first().waitFor();
  await button(paste, "Close").click();
  await variable(right, "MOVE_OK").waitFor();
  await variable(right, "MOVE_DENIED").waitFor();
  assert.equal(await page.evaluate(() => window.environment.system.MOVE_DENIED.value), "");

  const move = dialog("Move environment variables");
  await leftList.press("F6");
  for (const name of ["MOVE_OK", "MOVE_DENIED"]) await move.getByLabel("Action for " + name).selectOption("replace");
  await page.evaluate(() => { window.failEnvironmentMoveName = "MOVE_DENIED"; });
  await button(move, "Move").click();
  await move.getByText("Moved", { exact: true }).waitFor();
  await move.getByText("Authorization declined or access denied", { exact: true }).waitFor();
  await button(move, "Close").click();
  await variable(left, "MOVE_OK").waitFor({ state: "detached" });
  await variable(left, "MOVE_DENIED").waitFor();
  await page.evaluate(() => { window.failEnvironmentMoveName = null; });
  await variable(right, "MOVE_OK").click();
  await rightList.press("F6");
  await button(move, "Move").click();
  await move.getByText("Moved", { exact: true }).waitFor();
  await button(move, "Close").click();
  await variable(right, "MOVE_OK").waitFor({ state: "detached" });
  await variable(left, "MOVE_OK").waitFor();

  await leaveScope(right);
  const rightFiles = page.locator("#right-files");
  const exportRow = (name) => rightFiles.locator(`[role="option"][data-tooltip="${name}"]`);
  async function selectExports(names) {
    await leftList.press("Space");
    await leftList.locator(".file-row.marked").first().waitFor({ state: "hidden" });
    for (const name of names) {
      await focusVariable(name);
      if (names.length > 1) await leftList.press("Insert");
    }
  }
  const moveToFile = dialog("Move environment variables to files");
  const exportDialog = dialog("Export environment variables");
  const importDialog = dialog("Import environment variables");
  const fileConflict = dialog("File already exists");
  const exportNames = ["EXPORT_ONE", "EXPORT_TWO"];
  const exportRoot = (await page.locator("#right-path").getAttribute("data-path")).replaceAll("\\", "/");
  const exportKey = (name) => exportRoot + "/" + name;
  const exported = (name) => page.evaluate((key) => window.environmentExports[key], exportKey(name));
  const exportResult = (review, name) => review.getByRole("listitem").filter({ hasText: name + ".json" });
  async function startExport(review, label, key) {
    await leftList.press(key);
    const submit = button(review, label).and(review.locator(":focus"));
    await submit.waitFor();
    assert.ok(await submit.evaluate((element) => getComputedStyle(element).outlineStyle === "solid"));
    await page.keyboard.press("Shift+Tab");
    assert.ok(await button(review, "Cancel").evaluate((element) => document.activeElement === element));
    await page.keyboard.press("Tab");
    await submit.waitFor();
    await page.keyboard.press("Enter");
  }
  const closeExport = (review) => button(review, "Close").click();
  const handleConflict = async (name, decision, readOnly = false, remember = false) => {
    await fileConflict.getByText(exportKey(name), { exact: true }).waitFor();
    assert.ok(await fileConflict.getByRole("rowheader", { name: "Incoming", exact: true }).isVisible());
    assert.ok(await fileConflict.getByRole("rowheader", { name: "Existing", exact: true }).isVisible());
    if (remember) await fileConflict.getByRole("checkbox", { name: readOnly ? "Remember choice for read-only files" : "Remember choice", exact: true }).check();
    if (readOnly) assert.ok(await fileConflict.getByText("(read-only)", { exact: false }).isVisible());
    await button(fileConflict, decision).click();
  };
  await selectExports(exportNames);
  await variable(left, "EXPORT_ONE").click({ button: "right" });
  await variableMenu.getByRole("menuitem", { name: "Rename", exact: true }).click();
  assert.equal(await renameName.inputValue(), "EXPORT_ONE");
  await button(renameVariable, "Cancel").click();
  await selectExports(["EXPORT_ONE"]);
  await startExport(exportDialog, "Export", "F5");
  await exportResult(exportDialog, "EXPORT_ONE").getByText("Exported", { exact: true }).waitFor();
  await closeExport(exportDialog);
  await exportRow("EXPORT_ONE.json").waitFor();
  const payload = JSON.parse(await exported("EXPORT_ONE.json"));
  assert.equal(payload.format, "dirlume-environment");
  assert.deepEqual(payload.variables, [{
    name: "EXPORT_ONE", value: " %USERPROFILE%\\one\nnext line ", kind: "expandable",
    source: "HKCU", overriddenBy: "fixture overlay", scope: "user",
  }]);
  assert.equal(await page.evaluate(() => Object.keys(window.environmentExports).length), 1);

  for (const [decision, outcome, overwritten] of [
    ["Skip", "Skipped", false], ["Cancel", "Canceled", false], ["Overwrite", "Exported", true],
  ]) {
    await page.evaluate((key) => { window.environmentExports[key] = "existing fixture"; }, exportKey("EXPORT_ONE.json"));
    await selectExports(["EXPORT_ONE"]);
    await startExport(exportDialog, "Export", "F5");
    await handleConflict("EXPORT_ONE.json", decision);
    await exportResult(exportDialog, "EXPORT_ONE").getByText(outcome, { exact: true }).waitFor();
    assert.equal(await exported("EXPORT_ONE.json"), overwritten ? JSON.stringify(payload, null, 2) + "\n" : "existing fixture");
    await closeExport(exportDialog);
  }

  await page.evaluate(() => { window.environmentExports = {}; });
  await selectExports(exportNames);
  await startExport(exportDialog, "Export", "F5");
  for (const name of exportNames) await exportResult(exportDialog, name).getByText("Exported", { exact: true }).waitFor();
  await closeExport(exportDialog);
  assert.equal(await page.evaluate(() => Object.keys(window.environmentExports).length), 2);
  const secondPayload = JSON.parse(await exported("EXPORT_TWO.json"));
  assert.equal(secondPayload.variables[0].name, "EXPORT_TWO");
  assert.equal(secondPayload.variables[0].value, "");
  for (const name of exportNames) {
    await exportRow(name + ".json").click();
    await rightFiles.press("F5");
    await importDialog.getByLabel("Action for " + name).selectOption("replace");
    await button(importDialog, "Import").click();
    await importDialog.getByText("Imported", { exact: true }).waitFor();
    await button(importDialog, "Close").click();
  }

  await page.evaluate((key) => {
    window.environmentExportReadOnly = ["EXPORT_TWO.json"];
    window.environmentExports[key] = "read-only fixture";
  }, exportKey("EXPORT_TWO.json"));
  await selectExports(exportNames);
  await startExport(exportDialog, "Export", "F5");
  await handleConflict("EXPORT_ONE.json", "Overwrite", false, true);
  await handleConflict("EXPORT_TWO.json", "Skip", true, true);
  await exportResult(exportDialog, "EXPORT_ONE").getByText("Exported", { exact: true }).waitFor();
  await exportResult(exportDialog, "EXPORT_TWO").getByText("Skipped", { exact: true }).waitFor();
  assert.equal(await exported("EXPORT_TWO.json"), "read-only fixture");
  await closeExport(exportDialog);

  await startExport(exportDialog, "Export", "F5");
  await handleConflict("EXPORT_ONE.json", "Overwrite all");
  for (const name of exportNames) await exportResult(exportDialog, name).getByText("Exported", { exact: true }).waitFor();
  assert.deepEqual(JSON.parse(await exported("EXPORT_TWO.json")), secondPayload);
  await closeExport(exportDialog);

  await startExport(moveToFile, "Move", "F6");
  await handleConflict("EXPORT_ONE.json", "Cancel");
  await exportResult(moveToFile, "EXPORT_ONE").getByText("Canceled", { exact: true }).waitFor();
  assert.ok(await variable(left, "EXPORT_ONE").isVisible());
  await closeExport(moveToFile);
  await page.evaluate(() => { window.failEnvironmentExport = "EXPORT_TWO"; });
  await startExport(moveToFile, "Move", "F6");
  await handleConflict("EXPORT_ONE.json", "Overwrite");
  await exportResult(moveToFile, "EXPORT_ONE").getByText("Moved", { exact: true }).waitFor();
  await exportResult(moveToFile, "EXPORT_TWO").getByText("Fixture write error.").waitFor();
  await closeExport(moveToFile);
  await variable(left, "EXPORT_ONE").waitFor({ state: "detached" });
  assert.ok(await variable(left, "EXPORT_TWO").isVisible());
  assert.deepEqual(JSON.parse(await exported("EXPORT_TWO.json")), secondPayload);

  await selectExports(["EXPORT_TWO"]);
  await startExport(moveToFile, "Move", "F6");
  await exportResult(moveToFile, "EXPORT_TWO").getByText("Failed", { exact: true }).waitFor();
  await closeExport(moveToFile);
  await page.evaluate(() => { window.failEnvironmentExport = null; });
  await startExport(moveToFile, "Move", "F6");
  await handleConflict("EXPORT_TWO.json", "Skip", true);
  await exportResult(moveToFile, "EXPORT_TWO").getByText("Skipped", { exact: true }).waitFor();
  await closeExport(moveToFile);
  assert.ok(await variable(left, "EXPORT_TWO").isVisible());

  const movedExport = "legacy.dirlume-env.json";
  await page.evaluate(({ key, legacy }) => {
    window.environmentExports[key] = JSON.stringify(legacy);
    delete window.environment.user.EXPORT_TWO;
  }, { key: exportKey(movedExport), legacy: { ...payload, variables: [...payload.variables, ...secondPayload.variables] } });
  await button(page.locator("#right-pane"), "Refresh folder").click();
  await exportRow(movedExport).waitFor();
  await page.evaluate(() => { window.failEnvironmentMoveName = "EXPORT_TWO"; });
  await exportRow(movedExport).click();
  await rightFiles.press("F6");
  await button(move, "Move").click();
  await move.getByRole("alert").getByText("The source export file was kept.").waitFor();
  await exportRow(movedExport).waitFor();
  await variable(left, "EXPORT_ONE").waitFor();
  await page.evaluate(() => { window.failEnvironmentMoveName = null; });
  await button(move, "Review current definitions").click();
  await move.getByLabel("Action for EXPORT_ONE").selectOption("replace");
  await button(move, "Move").click();
  await move.getByText("Moved", { exact: true }).first().waitFor();
  await button(move, "Close").click();
  await exportRow(movedExport).waitFor({ state: "detached" });
  await variable(left, "EXPORT_TWO").waitFor();
  assert.deepEqual(await page.evaluate(() => [window.environment.user.EXPORT_ONE.kind, window.environment.user.EXPORT_TWO.value]), ["expandable", ""]);
  await exportRow("note.txt").click();
  await rightFiles.press("F6");
  await move.getByRole("alert").getByText("This data is not a Dirlume environment export.").waitFor();
  assert.equal(await button(move, "Move").isDisabled(), true);
  await button(move, "Cancel").click();
  await exportRow("note.txt").waitFor();
  await enter("right", "System variables");

  await leftList.getByRole("option", { name: "..", exact: true }).click();
  await leftList.press("Enter");
  await leftList.getByRole("option", { name: "User variables", exact: true, selected: true }).waitFor();
  await leftList.getByRole("option", { name: "..", exact: true }).click();
  await leftList.press("Enter");
  await leftFiles.getByRole("option", { name: /^note\.txt/, selected: true }).waitFor();
  assert.equal(await fileFilter.inputValue(), "note");
  assert.match(await page.locator("#left-path").getAttribute("data-path"), /fixture$/);
  for (const method of ["toolbar", "shortcut"]) {
    await enter("left", "User variables");
    const parent = () => method === "toolbar" ? button(left, "Parent folder").click() : leftList.press("Control+PageUp");
    await parent();
    await leftList.getByRole("option", { name: "User variables", exact: true, selected: true }).waitFor();
    await parent();
    await leftFiles.getByRole("option", { name: /^note\.txt/, selected: true }).waitFor();
    assert.equal(await fileFilter.inputValue(), "note");
    assert.match(await page.locator("#left-path").getAttribute("data-path"), /fixture$/);
  }
  await leaveScope(right);
  const process = await enter("right", "Dirlume process environment");
  assert.equal(await button(process, "Edit").count(), 0);
  await variable(process, "VALUE").click({ button: "right" });
  await variableMenu.waitFor();
  assert.equal(await variableMenu.getByRole("menuitem", { name: "Delete", exact: true }).count(), 0);
  await variableMenu.press("Escape");
  await rightList.press("Delete");
  assert.equal(await deleteVariable.count(), 0);
  await rightList.press("Alt+p");
  await variable(process, "PROMPT").and(selected(process)).waitFor();
  await quick(process).press("Escape");
  await variable(process, "VALUE").click();
  await button(process, "Inspect").click();
  const inherited = dialog("Inspect environment variable");
  assert.equal(await inherited.getByRole("textbox", { name: "Value", exact: true }).inputValue(), "inherited value");
  assert.equal(await inherited.getByLabel("Value type").count(), 0);
  assert.ok(await inherited.getByLabel("Variable name").evaluate((field) => {
    const value = field.closest("form").querySelector("textarea");
    return Math.abs(field.getBoundingClientRect().width - value.getBoundingClientRect().width) < 1;
  }));
  await button(inherited, "Close").click();
  await leaveScope(process);
  for (const binding of [["Ctrl+Alt+M"], []]) {
    await page.evaluate((quickSearch) => {
      const key = "dirlume.preferences.v1";
      const preferences = JSON.parse(localStorage.getItem(key));
      localStorage.setItem(key, JSON.stringify({ ...preferences, activeShortcutScheme: "environment-keys",
        shortcutSchemes: [{ id: "environment-keys", name: "Environment keys",
          bindings: { quickSearch, recycle: [], recycleAlternate: [], delete: quickSearch.length ? ["Ctrl+Alt+Y"] : [],
            move: quickSearch.length ? ["Ctrl+Alt+Q"] : [] } }] }));
    }, binding);
    await page.reload();
    await enter("left", "User variables");
    await focusVariable("VALUE");
    for (const defaultKey of ["F8", "Shift+Delete", "Delete"]) await leftList.press(defaultKey);
    assert.equal(await deleteVariable.count(), 0);
    await leftList.press("Control+Alt+y");
    if (binding.length) {
      await deleteVariable.getByText("Permanently delete the saved definition of VALUE?").waitFor();
      await button(deleteVariable, "Cancel").click();
    } else assert.equal(await deleteVariable.count(), 0);
    await leftList.press("F6");
    assert.equal(await moveToFile.count(), 0);
    await leftList.press("Control+Alt+q");
    if (binding.length) {
      await moveToFile.getByText("VALUE.json", { exact: true }).waitFor();
      await button(moveToFile, "Cancel").click();
    } else assert.equal(await moveToFile.count(), 0);
    await leftList.press("Alt+p");
    await leftList.press("Alt+2");
    assert.equal(await quick(left).count(), 0);
    await leftList.press("Control+Alt+m");
    if (binding.length) {
      await quick(left).fill("profile");
      await variable(left, "PROFILE").and(selected(left)).waitFor();
      await quick(left).press("Escape");
    } else assert.equal(await quick(left).count(), 0);
    await leaveScope(left);
    await page.waitForFunction(() => document.activeElement?.id === "left-files");
  }
  console.log("Verified environment dialogs, shortcuts, clipboard data, scope transfers, file export and import, and source retention on failure.");
} finally {
  await browser.close();
}

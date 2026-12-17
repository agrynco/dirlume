import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { openCommandTools } from "./menu-header-smoke.mjs";
import { openSourcePicker, pickSource } from "./pane-source-smoke-helpers.mjs";
import { installTerminalOutputFixture, pasteTerminal } from "./terminal-smoke-helpers.mjs";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 720, height: 520 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("http://dirlume.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
  });
  await installTerminalOutputFixture(page);
  await page.addInitScript(() => {
    const folder = /Windows/.test(navigator.userAgent) ? "C:\\fixture" : "/fixture";
    const path = (name) => `${folder}${folder.startsWith("C:") ? "\\" : "/"}${name}`;
    const local = { path: path(".dirlume-menu.json"), personal: false, writable: true, revision: "v1", approved: false, error: null,
      entries: [{ kind: "submenu", label: "Tools", hotkey: "T", children: [
        { kind: "command", label: "Print {{focusedName}}", hotkey: "F4", visibility: "file", mask: "*.txt",
          steps: ["echo {{focusedPath}} {{prompt:value}}"], prompts: [{ name: "value", label: "Message", initial: "default" }] },
        { kind: "separator" },
        { kind: "command", label: "Only folders", hotkey: "D", visibility: "folder", mask: "", steps: ["echo folder"], prompts: [] },
      ] }] };
    const parent = { ...local, path: folder.startsWith("C:") ? "C:\\.dirlume-menu.json" : "/.dirlume-menu.json",
      writable: false, entries: local.entries, approved: true };
    const broken = { ...parent, path: "/broken/.dirlume-menu.json", entries: [], error: "Unreadable menu fixture." };
    const personal = { path: "/profile/user-menu.json", personal: true, writable: true, revision: null, approved: true, entries: [], error: null,
      ...JSON.parse(localStorage.getItem("fixture.personal-menu") ?? "null") };
    const state = window.menuFixture = { runs: [], reviews: [], saves: [], terminals: [], writes: [], local, personal };
    const listing = { omitted: 0, elevated: false, entries: [
      { name: "note.txt", directory: false, size: 5, hidden: false, modified: 0 },
    ] };
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (command, args) => {
        if (command === "locations") return [{ label: "Home", path: folder }];
        if (command === "file_icons" || command === "installed_fonts") return [];
        if (command === "list_directory") return { ...listing, path: args.path, parent: null };
        if (command === "ssh_profiles") return [{ id: "ssh", label: "SSH fixture", host: "fixture", port: 22 }];
        if (command === "ftp_profiles") return [{ id: "ftp", label: "FTP fixture", host: "fixture", port: 21 }];
        if (command === "connect_ssh") return { kind: "connected", id: 17, address: "SSH fixture", origin: "sftp://fixture", segments: ["workspace", "inner"], listing };
        if (command === "connect_ftp") return { id: 19, address: "FTP fixture", origin: "ftp://fixture", segments: ["incoming"], listing };
        if (command === "list_ssh" || command === "list_ftp") return listing;
        if (command === "user_menu_sources") return args.folder ? [local, parent, broken, personal] : [personal];
        if (command === "copy_path") { window.menuFixture.clipboard = args.path; return null; }
        if (command === "clipboard_text") return window.menuFixture.clipboard ?? "";
        if (command === "approve_user_menu") {
          window.menuFixture.reviews.push(args.source);
          assertRevision(args.source, local);
          local.approved = true;
          return null;
        }
        if (command === "save_user_menu") {
          window.menuFixture.saves.push(args);
          const target = args.source.path === local.path ? local : personal;
          if (target === personal && target.revision === null) {
            Object.assign(target, { revision: "external-v1", entries: [
              { kind: "command", label: "External edit", hotkey: "", visibility: "always", mask: "", steps: ["echo external"], prompts: [] }
            ] });
          }
          assertRevision(args.source, target);
          Object.assign(target, { entries: args.entries, revision: `saved-${window.menuFixture.saves.length}`, approved: target.personal });
          if (target.personal) localStorage.setItem("fixture.personal-menu", JSON.stringify(target));
          return target;
        }
        if (command === "prepare_user_menu_command") {
          if (args.remote && state.disconnected) throw Error("Connect to the SSH server first.");
          const request = args.request;
          const source = [local, parent, personal].find(({ path }) => path === request.source.path);
          assertRevision(request.source, source);
          if (!source.approved) throw Error("Review and approve this version of the folder menu before running commands.");
          const entry = request.index.reduce((entry, index) => entry.children[index], { children: source.entries });
          state.runs.push({ userMenu: request, remote: args.remote });
          return { label: entry.label, steps: entry.steps, values: {
            activeFolder: [request.folder], focusedPath: request.focused ? [request.focused] : [],
            ...Object.fromEntries(Object.entries(request.inputs).map(([name, value]) => [`prompt:${name}`, [value]])),
          } };
        }
        if (command === "open_terminal") {
          const { id, directory, ssh, promptToken } = args.request;
          const windows = !ssh && folder.startsWith("C:");
          const cwd = ssh ? "/" + ssh.segments.join("/") : directory;
          const emit = window.terminalOutputFixture.open(args.request, args.output);
          const prompt = () => emit({ event: "data", data: btoa(
            `\x1b]2;${promptToken}:1:${btoa(cwd)}:::${windows ? "powershell" : "bash"}:\x07`) });
          state.terminals.push({ id, directory: cwd, ssh: ssh?.connection, prompt });
          queueMicrotask(prompt);
          return true;
        }
        if (command === "read_ssh_terminal") return window.terminalOutputFixture.read(args.id);
        if (command === "close_terminal") return window.terminalOutputFixture.close(args.id);
        if (command === "write_terminal") {
          state.writes.push(args);
          if (args.data.endsWith("\r")) state.terminals.find(({ id }) => id === args.id)?.prompt();
          return null;
        }
        return null;
      },
    };
    function assertRevision(source, target) {
      if (source.revision !== target.revision) throw Error("The menu definition changed on disk. Reload before continuing.");
    }
  });
  await page.goto("http://dirlume.test/");
  const note = (side = "left") => page.locator(`#${side}-files [data-tooltip="note.txt"]`);
  await note().click().catch(async (error) => {
    console.error(errors.join("\n"));
    throw error;
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  async function openMenu() {
    const item = (await openCommandTools(page)).getByRole("menuitem", { name: "User Menu", exact: true });
    assert.equal(await item.locator("kbd").textContent(), "F2");
    await item.click();
  }
  const list = () => page.getByRole("listbox", { name: "Menu entries" });
  const launcher = page.getByRole("dialog", { name: "User Menu", exact: true });
  const source = page.getByRole("combobox", { name: "Menu source" });
  const name = () => page.getByRole("textbox", { name: "Name", exact: true });
  const shell = () => page.getByRole("textbox", { name: "Shell commands", exact: true });
  const shellText = async () => (await shell().locator(".cm-line").allTextContents()).join("\n");
  const inlineRename = page.getByRole("textbox", { name: "New name for note.txt", exact: true });
  const settingsKey = "dirlume.preferences.v1";
  await page.keyboard.press("F2");
  await launcher.waitFor();
  assert.equal(await inlineRename.count(), 0);
  await page.keyboard.press("Escape");
  await note("right").click();
  await page.keyboard.press("F2");
  await launcher.waitFor();
  await list().press("t");
  assert.equal(await list().locator("hr").count(), 1);
  await list().press("F4");
  await page.getByRole("dialog", { name: "Review folder menu" }).waitFor();
  assert.equal(await page.evaluate(() => window.menuFixture.runs.length), 0);
  await button("Approve this version").click();
  await page.getByRole("option", { name: /Print note\.txt/ }).waitFor();
  assert.equal(await page.getByRole("option", { name: /Only folders/ }).count(), 0);
  await list().press("Control+h");
  await page.getByRole("option", { name: /Only folders/ }).waitFor();
  await list().press("d");
  assert.equal(await page.evaluate(() => window.menuFixture.runs.length), 0);
  await list().press("F4");
  const input = page.getByRole("textbox", { name: "Message" });
  await input.press("Escape");
  await list().press("F4");
  await input.fill("a $b & 'c'");
  await button("Run").click();
  await page.waitForFunction(() => window.menuFixture.runs.length === 1);
  const { runs, reviews } = await page.evaluate(() => window.menuFixture);
  assert.equal(reviews.length, 1);
  assert.deepEqual(runs[0].userMenu.index, [0, 0]);
  assert.equal(runs[0].userMenu.source.revision, "v1");
  assert.ok(runs[0].userMenu.focused.replaceAll("\\", "/").endsWith("/fixture/note.txt"));
  assert.equal(runs[0].userMenu.inputs.value, "a $b & 'c'");
  const submittedMenuCommand = () => window.menuFixture.writes.some(({ data }) => /base64 -d|FromBase64String/.test(data));
  await page.waitForFunction(submittedMenuCommand);
  await page.getByRole("button", { name: "Toggle terminal", exact: true }).click();
  await page.evaluate(() => Object.assign(window.menuFixture.local, { revision: "v2", approved: false }));
  await openMenu();
  await list().press("t");
  await list().press("F4");
  await page.getByRole("dialog", { name: "Review folder menu" }).waitFor();
  assert.equal(await page.evaluate(() => window.menuFixture.runs.length), 1);
  await button("Cancel").click();
  const toolsParent = page.getByRole("dialog", { name: "Tools", exact: true }).getByRole("button", { name: "Go up one menu level", exact: true });
  assert.equal(await toolsParent.textContent(), "..");
  assert.notEqual(await toolsParent.evaluate((node) => getComputedStyle(node).backgroundColor), "rgba(0, 0, 0, 0)");
  await toolsParent.click();
  await source.selectOption({ index: 1 });
  await launcher.getByText("Read only", { exact: true }).waitFor();
  assert.equal(await button("New command").count(), 0);
  await source.selectOption({ index: 2 });
  await launcher.getByRole("alert").filter({ hasText: "Unreadable menu fixture." }).waitFor();
  await source.selectOption({ label: "Personal menu" });
  const emptyMenu = launcher;
  await emptyMenu.getByText("No saved commands", { exact: true }).waitFor();
  assert.equal(await list().count(), 0);
  assert.equal(await emptyMenu.getByRole("checkbox", { name: "Show hidden entries" }).count(), 0);
  assert.equal(await emptyMenu.getByText("/profile/user-menu.json", { exact: true }).count(), 0);
  await button("Manage menus").click();
  const manage = page.getByRole("dialog", { name: "Manage menus", exact: true });
  const creation = manage.locator(".user-menu-create");
  await page.setViewportSize({ width: 320, height: 410 });
  await page.mouse.move(2, 2);
  const controls = await creation.evaluateAll((buttons) => buttons.map((node) => {
    const style = getComputedStyle(node);
    return { top: node.getBoundingClientRect().top, border: style.borderTopColor, shadow: style.boxShadow, radius: style.borderRadius,
      background: style.backgroundColor, icon: node.querySelector("svg")?.getAttribute("class"),
      clipped: node.scrollWidth > node.clientWidth };
  }));
  assert.equal(controls.length, 3);
  assert.ok(controls.every(({ border, background, shadow, radius, icon, clipped }) =>
    border === "rgba(0, 0, 0, 0)" && background !== "rgba(0, 0, 0, 0)" &&
    shadow !== "none" && radius === "6px" && icon && !clipped));
  assert.equal(new Set(controls.map(({ icon }) => icon)).size, 3);
  assert.notEqual(controls[0].background, controls[1].background);
  assert.ok(controls[2].top > controls[0].top);
  await manage.getByRole("button", { name: "New command", exact: true }).click();
  await page.getByRole("dialog", { name: "New command", exact: true }).waitFor();
  await button("Cancel").click();
  await manage.getByRole("button", { name: "New submenu", exact: true }).press("Enter");
  await name().fill("New group");
  await button("Apply").click();
  await manage.getByRole("button", { name: "Add separator", exact: true }).press("Space");
  await manage.getByRole("option", { name: "Separator", exact: true }).waitFor();
  assert.equal(await manage.getByRole("button", { name: "Save menu", exact: true }).isEnabled(), true);
  await button("Discard changes").click();
  const create = button("New command");
  assert.equal(await create.evaluate((element) => document.activeElement === element && element.classList.contains("primary")), true);
  assert.ok(await emptyMenu.locator(".dialog-body").evaluate((element) => parseFloat(getComputedStyle(element).paddingInlineStart) >= 12));
  await page.setViewportSize({ width: 400, height: 330 });
  await create.press("Enter");
  const editor = page.getByRole("dialog", { name: "New command", exact: true });
  await editor.waitFor();
  assert.equal(await name().evaluate((element) => document.activeElement === element), true);
  assert.equal(await editor.getByRole("textbox", { name: "Menu hotkey" }).isVisible(), false);
  assert.equal(await button("Save command").isEnabled(), false);
  await page.setViewportSize({ width: 1100, height: 720 });
  const initialBounds = await editor.boundingBox();
  const initialEditorHeight = (await editor.locator(".code-surface").boundingBox()).height;
  const corner = await editor.locator('[data-resize-edge="se"]').boundingBox();
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
  await page.mouse.down();
  await page.mouse.move(corner.x + corner.width / 2 + 60, corner.y + corner.height / 2 + 40, { steps: 4 });
  await page.mouse.up();
  const resized = await editor.boundingBox();
  assert.ok(resized.width - initialBounds.width >= 100 && resized.height - initialBounds.height >= 65);
  assert.ok((await editor.locator(".code-surface").boundingBox()).height - initialEditorHeight >= 65);
  assert.ok((await button("Save command").boundingBox()).y < resized.y + resized.height);
  await name().fill("Personal command");
  const isWindows = await page.evaluate(() => /Windows/.test(navigator.userAgent));
  await shell().fill(isWindows ? "param($Path)" : 'for value in "example"; do echo "$value"; done');
  await shell().locator(".syntax-keyword").filter({ hasText: isWindows ? "param" : "for" }).first().waitFor();
  await shell().fill("pwd");
  const insert = page.getByRole("combobox", { name: "Insert value" });
  await insert.focus();
  await insert.selectOption("activeFolder");
  const commandWithToken = await shellText();
  const token = "{{activeFolder}}";
  assert.ok(commandWithToken.includes(token));
  await page.waitForFunction((caret) => {
    const field = document.activeElement;
    const selection = document.getSelection();
    if (!field?.matches(".cm-content") || !selection?.isCollapsed || !field.contains(selection.anchorNode)) return false;
    const before = document.createRange();
    before.selectNodeContents(field);
    before.setEnd(selection.anchorNode, selection.anchorOffset);
    return before.toString().length === caret;
  }, commandWithToken.indexOf(token) + token.length);
  await button("Close dialog").click();
  const unsaved = page.getByRole("dialog", { name: "Unsaved changes", exact: true });
  await unsaved.getByRole("button", { name: "Keep editing", exact: true }).press("Enter");
  assert.equal(await shellText(), commandWithToken);
  await shell().fill(Array(101).fill("pwd").join("\n"));
  await editor.getByRole("alert").filter({ hasText: "A command can contain up to 100 steps." }).waitFor();
  assert.equal(await button("Save command").isDisabled(), true);
  await shell().press("ControlOrMeta+a");
  await shell().press("Backspace");
  assert.equal(await shellText(), "");
  const pasted = "pwd\n\n  \necho ordered\n";
  await pasteTerminal(shell(), pasted);
  assert.equal(await shellText(), pasted);
  assert.ok(await button("Save command").isEnabled());
  const contrast = await button("Save command").evaluate((node) => {
    const root = document.documentElement;
    const original = root.dataset.theme;
    const luminance = (rgb) => {
      const values = rgb.match(/[\d.]+/g).map((value) => Number(value) / 255)
        .map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
      return 0.2126 * values[0] + 0.7152 * values[1] + 0.0722 * values[2];
    };
    try {
      return ["light", "dark", "lavender", "emerald", "midnight", "sunrise", "classic-blue"].map((theme) => {
        root.dataset.theme = theme;
        const style = getComputedStyle(node);
        const foreground = luminance(style.color);
        const background = luminance(style.backgroundColor);
        node.disabled = true;
        const disabledBackground = getComputedStyle(node).backgroundColor;
        node.disabled = false;
        return { theme, ratio: (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05),
          distinct: disabledBackground !== style.backgroundColor };
      });
    } finally {
      root.dataset.theme = original;
    }
  });
  for (const { theme, ratio, distinct } of contrast) {
    assert.ok(ratio >= 4.5 && distinct, `${theme} primary action contrast is ${ratio}`);
  }
  await button("Cancel").press("Tab");
  assert.equal(await button("Save command").evaluate((node) => node.matches(":focus-visible") && getComputedStyle(node).outlineStyle !== "none"), true);
  assert.equal(await editor.locator('[data-access-key="m"]').count(), 0);
  if (process.env.DIRLUME_USER_MENU_PREVIEW) {
    await page.evaluate(() => new Promise((ready) => requestAnimationFrame(() => requestAnimationFrame(ready))));
    await editor.screenshot({ path: ".smoke/user-menu-766-editor.png" });
  }
  await page.setViewportSize({ width: 400, height: 330 });
  await button("Save command").press("Enter");
  await page.getByRole("alert").filter({ hasText: "The menu definition changed on disk" }).waitFor();
  assert.equal(await name().inputValue(), "Personal command");
  assert.equal(await shellText(), pasted);
  await button("Reload menu and keep draft").click();
  await editor.getByRole("status").filter({ hasText: "Save your draft as a new entry" }).waitFor();
  await button("Save command").click();
  await list().getByRole("option", { name: "Personal command", selected: true }).waitFor();
  assert.equal(await list().evaluate((element) => document.activeElement === element), true);
  assert.equal(await source.inputValue(), "/profile/user-menu.json");
  assert.deepEqual(await page.evaluate(() => window.menuFixture.saves[1].entries.map(({ label }) => label)), ["External edit", "Personal command"]);
  assert.deepEqual(await page.evaluate(() => window.menuFixture.saves[1].entries.at(-1).steps), ["pwd", "echo ordered"]);
  assert.equal(await page.evaluate(() => window.menuFixture.runs.length), 1);
  await launcher.getByRole("button", { name: "Edit", exact: true }).click();
  const existingEditor = page.getByRole("dialog", { name: "Edit command", exact: true });
  await existingEditor.waitFor();
  await page.setViewportSize({ width: 1100, height: 720 });
  assert.equal((await existingEditor.boundingBox()).width, resized.width);
  await name().fill("Temporary name");
  await button("Close dialog").click();
  await unsaved.getByRole("button", { name: "Discard changes", exact: true }).click();
  await list().getByRole("option", { name: "Personal command", exact: true }).waitFor();
  await launcher.getByRole("button", { name: "Edit", exact: true }).click();
  await name().fill("Working folder");
  await button("Save command").click();
  await list().getByRole("option", { name: "Working folder", selected: true }).waitFor();
  assert.equal(await page.evaluate(() => window.menuFixture.runs.length), 1);
  await list().press("Enter");
  await page.waitForFunction(() => window.menuFixture.runs.length === 2);
  assert.deepEqual(await page.evaluate(() => window.menuFixture.runs[1].userMenu.index), [1]);
  await page.waitForFunction(() => window.menuFixture.writes.filter(({ data }) => /base64 -d|FromBase64String/.test(data)).length === 2);
  assert.deepEqual(await page.evaluate(() => window.menuFixture.terminals.map(({ id }) => id)),
    await page.evaluate(() => [...new Set(window.menuFixture.writes.map(({ id }) => id))]));
  await page.evaluate((key) => localStorage.setItem(key, JSON.stringify({ theme: "dark" })), settingsKey);
  await page.setViewportSize({ width: 730, height: 540 });
  await page.reload();
  await page.locator('html[data-theme="dark"]').waitFor();
  await note().click();
  await page.keyboard.press("F2");
  await source.selectOption({ label: "Personal menu" });
  await list().getByRole("option", { name: "Working folder" }).waitFor();
  await source.selectOption({ label: "Current folder menu" });
  await list().press("t");
  await button("New command").click();
  await name().fill("Hidden command");
  await shell().fill("echo hidden");
  await name().press("F2");
  await name().waitFor();
  assert.equal(await launcher.count(), 0);
  await page.getByText("Advanced options", { exact: true }).click();
  await page.getByLabel("Visibility").selectOption("folder");
  if (process.env.DIRLUME_USER_MENU_PREVIEW) {
    await page.setViewportSize({ width: 400, height: 330 });
    await page.getByLabel("Visibility").focus();
    await editor.screenshot({ path: ".smoke/user-menu-766-advanced-dark.png" });
    await page.setViewportSize({ width: 730, height: 540 });
  }
  await button("Save command").click();
  const tools = page.getByRole("dialog", { name: "Tools", exact: true });
  await tools.getByRole("status").filter({ hasText: "Use Show hidden entries" }).waitFor();
  assert.equal(await tools.getByRole("option", { name: "Hidden command" }).count(), 0);
  await tools.getByRole("checkbox", { name: "Show hidden entries" }).check();
  await tools.getByRole("option", { name: "Hidden command", selected: true }).waitFor();
  assert.equal(await source.inputValue(), await page.evaluate(() => window.menuFixture.local.path));
  assert.equal(await page.evaluate(() => window.menuFixture.runs.length), 0);

  await page.reload();
  await note().click();
  const hierarchy = await page.evaluate(() => {
    const command = (label, hotkey) => ({
      kind: "command", label, hotkey, visibility: "always", mask: "", steps: [`echo ${label}`, "pwd"], prompts: [],
    });
    const copy = command("Copy inside", "C");
    const move = command("Move me", "M");
    const bundle = { kind: "submenu", label: "Package", hotkey: "P", children: [
      { kind: "submenu", label: "Nested", hotkey: "N", children: [copy, { kind: "separator" }, command("Other item", "O")] },
    ] };
    const destination = { kind: "submenu", label: "Destination", hotkey: "D", children: [] };
    window.menuFixture.local.entries = [bundle, destination, move];
    return { copy, move, bundle, destination };
  });
  const row = (text) => list().getByRole("option", { name: new RegExp(`^${text}(?: |$)`) });
  const drag = (entry, target) => row(entry).dragTo(row(target));
  const up = button("Go up one menu level");
  await page.keyboard.press("F2");
  assert.equal(await up.count(), 0);
  await row("Destination").click();
  assert.equal(await up.textContent(), "..");
  assert.equal(await up.evaluate((node) => node === document.activeElement), true);
  await up.press("Enter");
  assert.equal(await row("Destination").getAttribute("aria-selected"), "true");
  await row("Package").click();
  await row("Nested").click();
  await row("Copy inside").waitFor();
  const upBounds = await up.boundingBox();
  const listBounds = await list().boundingBox();
  assert.ok(upBounds.width >= 42 && upBounds.height >= 30);
  assert.ok(Math.abs(upBounds.x - listBounds.x) <= 1 && upBounds.y + upBounds.height < listBounds.y);
  assert.ok(await up.evaluate((node) => {
    const dialog = node.closest("dialog");
    dialog.style.setProperty("--font-zoom-dialog", "10px");
    const style = getComputedStyle(node);
    const legible = parseFloat(style.fontSize) >= 16 && parseFloat(style.fontWeight) >= 700 &&
      style.backgroundColor !== "rgba(0, 0, 0, 0)" && style.color !== style.backgroundColor;
    dialog.style.removeProperty("--font-zoom-dialog");
    return legible;
  }));
  await up.hover();
  await page.getByRole("tooltip").filter({ hasText: "Go up one menu level" }).waitFor();
  await up.click();
  assert.equal(await row("Nested").getAttribute("aria-selected"), "true");
  await list().press("Enter");
  await row("Copy inside").waitFor();
  await list().press("ArrowLeft");
  await list().press("ArrowRight");
  await row("Copy inside").waitFor();
  await page.getByRole("dialog", { name: "Nested", exact: true }).getByRole("button", { name: "Close dialog", exact: true }).click();
  await page.getByRole("dialog", { name: "Nested", exact: true }).waitFor({ state: "hidden" });
  await page.waitForFunction(() => /-files$/.test(document.activeElement?.id));
  await page.keyboard.press("F2");
  await button("Manage menus").click();
  await row("Destination").click();
  assert.equal(await list().count(), 0);
  await up.press("ArrowLeft");
  assert.equal(await row("Destination").getAttribute("aria-selected"), "true");
  assert.equal(await up.count(), 0);
  assert.equal(await manage.getByRole("button", { name: "Back", exact: true }).isEnabled(), true);
  await row("Package").click();
  await row("Nested").waitFor();
  await list().press("ArrowLeft");
  await list().press("ArrowRight");
  await row("Nested").waitFor();
  await list().press("ArrowLeft");
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  await row("Package").dispatchEvent("dragstart", { dataTransfer: transfer });
  await row("Destination").locator("xpath=self::*[@data-drop-target]").waitFor();
  assert.equal(await row("Package").getAttribute("data-drop-target"), null);
  await row("Package").dispatchEvent("drop", { dataTransfer: transfer });
  await row("Package").dispatchEvent("dragend", { dataTransfer: transfer });
  await transfer.dispose();
  await row("Package").waitFor();
  assert.equal(await row("Nested").count(), 0);
  assert.equal(await button("Save menu").isEnabled(), false);
  assert.equal(await page.evaluate(() => window.menuFixture.runs.length), 0);

  await drag("Move me", "Destination");
  assert.equal(await row("Move me").count(), 0);
  await drag("Package", "Destination");
  assert.equal(await row("Package").count(), 0);
  await row("Destination").click();
  await row("Move me").waitFor();
  await row("Package").click();
  await row("Nested").click();
  await row("Copy inside").waitFor();
  await manage.getByRole("button", { name: "Copy", exact: true }).press("Enter");
  assert.deepEqual(await page.evaluate(() => JSON.parse(window.menuFixture.clipboard)), hierarchy.copy);
  await list().press("ArrowLeft");
  await list().press("ArrowLeft");
  await list().press("ArrowLeft");
  await manage.getByRole("button", { name: "Paste", exact: true }).press("Enter");
  await row("Copy inside").waitFor();
  await row("Destination").click();
  await row("Package").click();
  await list().press("ArrowLeft");
  await manage.getByRole("button", { name: "Copy", exact: true }).press("Enter");
  assert.deepEqual(await page.evaluate(() => JSON.parse(window.menuFixture.clipboard)), hierarchy.bundle);
  await list().press("ArrowLeft");
  const paste = manage.getByRole("button", { name: "Paste", exact: true });
  const copied = await page.evaluate(() => window.menuFixture.clipboard);
  await page.evaluate(() => { window.menuFixture.clipboard = "Unrelated text"; });
  await paste.click();
  await manage.getByRole("alert").filter({ hasText: "Copy an entry from this menu first" }).waitFor();
  assert.equal(await row("Package").count(), 0);
  await page.evaluate((copied) => { window.menuFixture.clipboard = copied; }, copied);
  await paste.click();
  await row("Package").waitFor();
  await button("Save menu").click();
  await page.waitForFunction(() => window.menuFixture.saves.length > 0);
  assert.deepEqual(await page.evaluate(() => window.menuFixture.local.entries), [
    { ...hierarchy.destination, children: [hierarchy.move, hierarchy.bundle] }, hierarchy.copy, hierarchy.bundle,
  ]);
  await manage.getByRole("button", { name: "Back", exact: true }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("F2");
  await button("Manage menus").click();
  await row("Package").waitFor();
  await drag("Copy inside", "Destination");
  assert.equal(await row("Copy inside").count(), 0);
  await manage.getByRole("button", { name: "Close dialog", exact: true }).click();
  await unsaved.getByText("Close User Menu and discard the unsaved menu changes?", { exact: true }).waitFor();
  await unsaved.getByRole("button", { name: "Keep editing", exact: true }).press("Enter");
  assert.equal(await manage.getByRole("button", { name: "Save menu", exact: true }).isEnabled(), true);
  await manage.getByRole("button", { name: "Close dialog", exact: true }).click();
  await unsaved.getByRole("button", { name: "Discard changes", exact: true }).click();
  await manage.waitFor({ state: "hidden" });
  await page.waitForFunction(() => /-files$/.test(document.activeElement?.id));
  await page.keyboard.press("F2");
  await row("Copy inside").waitFor();
  console.log("Verified submenu navigation, cancelled and successful drags, clipboard validation, and saved and discarded hierarchy changes.");

  await button("Manage menus").click();
  await manage.getByRole("button", { name: "Add separator", exact: true }).click();
  const remove = manage.getByRole("button", { name: "Remove", exact: true });
  const confirmRemoval = page.getByRole("dialog", { name: "Remove menu item?", exact: true });
  const cancelRemoval = confirmRemoval.getByRole("button", { name: "Cancel", exact: true });
  const acceptRemoval = confirmRemoval.getByRole("button", { name: "Remove", exact: true });
  await row("Copy inside").click();
  await remove.click();
  await confirmRemoval.getByText("Copy inside", { exact: true }).waitFor();
  assert.equal(await cancelRemoval.evaluate((element) => document.activeElement === element), true);
  await cancelRemoval.press("Enter");
  assert.equal(await remove.evaluate((element) => document.activeElement === element), true);
  assert.equal(await row("Copy inside").getAttribute("aria-selected"), "true");
  await list().press("ArrowDown");
  assert.equal(await row("Package").getAttribute("aria-selected"), "true");
  await remove.press("Enter");
  await confirmRemoval.getByText("Package", { exact: true }).waitFor();
  await confirmRemoval.getByText("All items inside this submenu will also be removed.", { exact: true }).waitFor();
  await cancelRemoval.press("Escape");
  assert.equal(await remove.evaluate((element) => document.activeElement === element), true);
  assert.equal(await row("Package").getAttribute("aria-selected"), "true");
  await row("Separator").waitFor();
  await remove.click();
  await acceptRemoval.click();
  assert.equal(await row("Package").count(), 0);
  await row("Destination").waitFor();
  assert.equal(await page.evaluate(() => window.menuFixture.local.entries.length), 3);
  await row("Separator").click();
  await remove.click();
  await confirmRemoval.getByText("Separator", { exact: true }).waitFor();
  assert.equal(await confirmRemoval.getByText("All items inside this submenu will also be removed.", { exact: true }).count(), 0);
  await acceptRemoval.press("Enter");
  assert.equal(await row("Separator").count(), 0);
  await button("Save menu").click();
  await page.waitForFunction(() => window.menuFixture.saves.length === 2);
  assert.deepEqual(await page.evaluate(() => window.menuFixture.local.entries), [
    { ...hierarchy.destination, children: [hierarchy.move, hierarchy.bundle] }, hierarchy.copy,
  ]);
  await row("Copy inside").click();
  await remove.click();
  await acceptRemoval.click();
  assert.equal(await row("Copy inside").count(), 0);
  await button("Discard changes").click();
  await row("Copy inside").waitFor();
  console.log("Verified named removal confirmations, Cancel and Escape focus, and draft save and discard.");

  const bindingCases = [
    { version: 11, bindings: { rename: ["F2"], userMenu: [] }, menu: "F2" },
    { version: 11, bindings: { rename: [], userMenu: ["Ctrl+Shift+M"] }, menu: "Ctrl+Shift+M" },
    { version: 11, bindings: { rename: ["F2", "F11"], userMenu: [] }, rename: "F2" },
    { version: 12, bindings: { rename: ["Ctrl+Shift+R"], userMenu: [] }, rename: "Ctrl+Shift+R" },
  ];
  for (const { version, bindings, menu, rename } of bindingCases) {
    await page.evaluate(({ key, version, bindings }) => localStorage.setItem(key, JSON.stringify({
      bindingDefaults: version, activeShortcutScheme: "custom", shortcutSchemes: [{ id: "custom", name: "Custom", bindings }],
    })), { key: settingsKey, version, bindings });
    await page.reload();
    await note().click();
    if (menu) {
      await page.keyboard.press(menu.replaceAll("Ctrl", "Control"));
      await launcher.waitFor();
      assert.equal(await inlineRename.count(), 0);
      await page.keyboard.press("Escape");
    }
    if (rename) {
      await page.keyboard.press(rename.replaceAll("Ctrl", "Control"));
      await inlineRename.waitFor();
      await inlineRename.press("F2");
      await inlineRename.waitFor();
      assert.equal(await launcher.count(), 0);
      await inlineRename.press("Escape");
    }
    const commands = await openCommandTools(page);
    assert.deepEqual(await commands.getByRole("menuitem", { name: "User Menu", exact: true }).locator("kbd").allTextContents(), menu ? [menu] : []);
  }

  await page.evaluate((key) => {
    localStorage.removeItem(key);
    localStorage.removeItem("dirlume.workspace.v1");
  }, settingsKey);
  await page.reload();
  const rightFiles = page.locator("#right-files");
  await pickSource(await openSourcePicker(page, "right"), "NetBox");
  await rightFiles.getByRole("option", { name: /^SSH fixture/ }).dblclick();
  await note("right").click();
  const activeTerminal = page.locator(".terminal-card:not([hidden])");
  const sshSurface = activeTerminal.locator("[data-terminal-session]");
  await activeTerminal.locator(".xterm-rows").waitFor();
  assert.equal(await activeTerminal.getAttribute("data-compact"), "true");
  const sshSession = Number(await sshSurface.getAttribute("data-terminal-session"));
  await rightFiles.press("F2");
  await list().getByRole("option", { name: "Working folder", exact: true }).click();
  await launcher.getByRole("button", { name: "Edit", exact: true }).click();
  await shell().fill('param()\nfor value in example; do echo "$value"; done');
  await shell().locator(".syntax-keyword").filter({ hasText: "for" }).first().waitFor();
  assert.equal(await shell().locator(".syntax-keyword").filter({ hasText: "param" }).count(), 0);
  await button("Cancel").click();
  await launcher.getByRole("button", { name: "Close dialog", exact: true }).click();
  const runWorkingFolder = async () => {
    await rightFiles.press("F2");
    await list().getByRole("option", { name: "Working folder", exact: true }).click();
    await launcher.getByRole("button", { name: "Run", exact: true }).click();
  };
  await runWorkingFolder();
  await page.waitForFunction(submittedMenuCommand);
  assert.equal(await activeTerminal.getAttribute("data-compact"), null);
  assert.equal(Number(await sshSurface.getAttribute("data-terminal-session")), sshSession);
  await runWorkingFolder();
  await page.waitForFunction(() => window.menuFixture.writes.filter(({ data }) => /base64 -d/.test(data)).length === 2);
  assert.deepEqual(await page.evaluate(() => window.menuFixture.runs.map(({ remote, userMenu }) => [remote, userMenu.source.folder, userMenu.folder])),
    [[17, null, "/workspace/inner"], [17, null, "/workspace/inner"]]);
  assert.deepEqual(await page.evaluate(() => window.menuFixture.terminals.filter(({ ssh }) => ssh !== undefined)
    .map(({ directory, ssh }) => [directory, ssh])), [["/workspace/inner", 17]]);
  if (process.platform !== "win32") {
    await page.evaluate(() => window.menuFixture.personal.entries.push({
      kind: "command", label: "Probe shell scope", hotkey: "", visibility: "always", mask: "", prompts: [],
      steps: ["printf '%s\\n' \"$dirlume_fixture_scope\"", "false", "printf '%s\\n' 'UNEXPECTED'"],
    }));
    await rightFiles.press("F2");
    await list().getByRole("option", { name: "Probe shell scope", exact: true }).click();
    await launcher.getByRole("button", { name: "Run", exact: true }).click();
    await page.waitForFunction(() => window.menuFixture.writes.filter(({ data }) => /base64 -d/.test(data)).length === 3);
    const data = await page.evaluate(() => window.menuFixture.writes.findLast(({ data }) => /base64 -d/.test(data)).data);
    const encoded = data.match(/printf '%s' '([^']+)' \| base64 -d/)[1];
    const script = Buffer.from(encoded, "base64").toString("utf8");
    const transcript = execFileSync("/bin/bash", ["-c", `dirlume_fixture_scope=scope-retained\n${script} 2>&1`], { encoding: "utf8" });
    assert.match(transcript, /^scope-retained$/m);
    assert.doesNotMatch(transcript, /UNEXPECTED/);
  }
  await page.evaluate(() => { window.menuFixture.disconnected = true; });
  await runWorkingFolder();
  await launcher.getByRole("alert").filter({ hasText: "Connect to the SSH server first." }).waitFor();
  assert.equal(await page.evaluate(() => window.menuFixture.terminals.filter(({ ssh }) => ssh !== undefined).length), 1);
  await page.keyboard.press("Escape");

  await pickSource(await openSourcePicker(page, "right"), "NetBox");
  await rightFiles.getByRole("option", { name: /^FTP fixture/ }).dblclick();
  await note("right").click();
  await rightFiles.press("F2");
  await list().getByRole("option", { name: "Working folder", exact: true }).click();
  await launcher.getByText("Choose a local or SSH folder to run User Menu commands.").waitFor();
  assert.equal(await launcher.getByRole("button", { name: "Run", exact: true }).isDisabled(), true);
  assert.equal(await launcher.getByRole("button", { name: "Edit", exact: true }).isEnabled(), true);
  assert.equal(await page.evaluate(() => window.menuFixture.runs.length), process.platform === "win32" ? 2 : 3);
  assert.deepEqual(errors, []);
  console.log("Verified both User Menu editor sizes, shell syntax, pasted steps, the step limit, primary action contrast and focus, submenu closing, and draft protection.");
} finally {
  await browser.close();
}

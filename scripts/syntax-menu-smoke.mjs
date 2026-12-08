import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { pickSource, sourcePicker } from "./pane-source-smoke-helpers.mjs";
import { testIdentifierRoles } from "./identifier-roles-smoke.mjs";
import { testJsonFormat } from "./json-format-smoke.mjs";
import { testTextContextMenu } from "./text-context-menu-smoke.mjs";

export async function testSyntaxMenu(userAgent) {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({ viewport: { width: 880, height: 550 }, userAgent });
    page.setDefaultTimeout(8000);
    await page.route("http://dirlume.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
    });
    await page.addInitScript(() => {
      const path = /Windows/i.test(navigator.userAgent) ? "C:\\fixture\\nginx\\conf.d" : "/fixture/nginx/conf.d";
      const entry = { name: "source.txt", directory: false, link: false, hidden: false, size: 30, modified: null };
      const site = { ...entry, name: "example.com" };
      const siteLink = { ...site, name: "linked.conf", link: true };
      const siteText = [
        "server {",
        "  listen 443 ssl; # HTTPS",
        "  return 301 https://$host$request_uri;",
        '  add_header X-Site "site: ${host}#1";',
        "}",
      ].join("\n");
      const batch = '@echo off\nrem Configure the fixture\nif %ERRORLEVEL% neq 0 (\n  echo "Failed"\n)\ncall "%~dp0build.bat"';
      const samples = {
        "test.sh": ['#!/usr/bin/env bash', '# Print the value', 'value="example"', 'if [[ -n "$value" ]]; then',
          '  printf \'%s\\n\' "$value"', 'fi'].join("\n"),
        "test.sql": "SELECT name, 'record' AS kind\nFROM entries\nWHERE count > 42;\nSELECT 0;",
        "test.js": 'function display() {\n  if (true) { // }\n    return { owner: "inside_js" };\n  }\n}',
        "test.html": '<section class="outer">\n  <div id="content">\n    inside_html\n  </div>\n</section>',
        "empty.js": "",
        "unfinished.html": "<section>\n  <p>Incomplete source",
        "package.json": "{}",
        "caller.ts": 'import { target } from "./utils";\nfunction inner() { return target(); }\nconst result = inner();\nmissingReference();',
        "utils.ts": "export function target() { return 2; }",
        "Fixture.csproj": "<Project />",
        "Consumer.cs": 'interface IWorker { string Run(); }\nclass Consumer {\n  string Read(IWorker worker) { var title = "é"; return worker.Run(); }\n}',
        "WorkerOne.cs": 'class WorkerOne : IWorker { public string Run() { return "one"; } }',
        "WorkerTwo.cs": 'class WorkerTwo : IWorker { public string Run() { return "two"; } }',
        "broken.html": "<div id=><b>value</b></div>",
        "broken.js": "function broken( {",
        "broken.ts": "const value: number = ;",
        "broken.cmd": "@echo off\ngoto Missing\n:finished\nexit /b",
        "broken.cs": "class Fixture { void Read( { }",
        "broken.sh": "#!/bin/sh\necho $NAME",
        "test.bat": batch,
        "uppercase.BAT": batch,
        "batch-source.txt": batch,
        "paged.sql": "",
      };
      const pages = [
        "SELECT name, 'in_buffer' AS value\nFROM example;\n",
        ...Array.from({ length: 6 }, (_, index) => `-- Buffer page ${index + 2}\n`),
        "SELECT\n  field\nFROM example",
        "\nWHERE name = 'outside_buffer';\n",
      ];
      const pageInfo = { id: 55, encoding: "utf8", length: 10 * 1024 * 1024, pageCount: pages.length };
      window.__TAURI_INTERNALS__ = {
        transformCallback: () => 1,
        invoke: async (command, args) => {
          if (command === "locations" || command === "user_folders") return [{ label: "Home", userFolder: true, path }];
          if (command === "list_directory") return { path, parent: null, entries: [entry, site, { ...site, name: "vhost.conf" },
            ...Object.entries(samples).map(([name, text]) => ({ ...entry, name, size: name === "paged.sql" ? pageInfo.length : text.length }))],
            omitted: 0 };
          if (command === "file_icons") return args.items.map(() => null);
          if (command === "analyze_editor_text") {
            if (window.analysisFailure) throw window.analysisFailure;
            if (args.analyzer === "roslyn") return args.source.includes("void Read( {") ? [
              { start: args.source.indexOf("{ }"), length: 1, severity: "error", message: "CS1026: ) expected" },
            ] : [];
            if (window.delayShellCheck) await new Promise((resolve) => { window.finishOldAnalysis = resolve; });
            return { comments: args.source.includes("$NAME") && !args.source.includes('"$NAME"') ? [
              { line: 2, column: 6, endLine: 2, endColumn: 11, level: "warning", code: 2086, message: "Double quote to prevent globbing and word splitting." },
            ] : [] };
          }
          if (command === "read_text") return { text: samples[args.name] ??
            (args.name === entry.name ? "fn main() { let ready = true; }" : siteText), encoding: "utf8" };
          if (command === "open_local_text_pages") return args.name === "paged.sql" ? pageInfo : null;
          if (command === "read_text_window") return pages.slice(args.start, args.start + args.count).map((text, offset) => ({
            text, firstLine: pages.slice(0, args.start + offset).join("").split("\n").length,
          }));
          if (command === "find_text_in_pages") {
            const offset = pages.at(-1).indexOf(args.query);
            return offset < 0 ? null : { from: { page: pages.length - 1, offset },
              to: { page: pages.length - 1, offset: offset + args.query.length } };
          }
          if (command === "save_text") { window.savedSyntax = { name: args.name, text: args.text }; return null; }
          if (command === "copy_path") { window.copiedSyntax = args.path; return null; }
          if (command === "ftp_profiles") return [];
          if (command === "ssh_profiles") return [{ id: "ssh", label: "SSH fixture", host: "fixture", port: 22 }];
          if (command === "connect_ssh") return { kind: "connected", id: 1, address: "fixture", origin: "sftp://fixture",
            segments: ["etc", "nginx", "sites-enabled"], listing: { entries: [site, siteLink], omitted: 0, elevated: false } };
          if (command === "read_ssh_text") return { text: siteText, encoding: "utf8", revision: "1" };
          if (command === "save_ssh_text") {
            window.linkSave = args;
            throw "The SSH file changed on the server. Reopen it before saving.";
          }
          return null;
        },
      };
    });
    await page.goto("http://dirlume.test/");
    const primary = await page.evaluate(() => /Macintosh/i.test(navigator.userAgent) ? "Meta" : "Control");
    const list = page.getByRole("listbox", { name: "left files", exact: true });
    const file = list.getByRole("option", { name: /^source.txt/ });
    const document = page.getByRole("region", { name: "source.txt", exact: true });
    const bar = document.getByRole("menubar", { name: "Document menu", exact: true });
    const syntax = bar.getByRole("menuitem", { name: "Syntax", exact: true });
    const choose = bar.getByRole("menuitem", { name: "Choose syntax…", exact: true });
    const picker = page.getByRole("dialog", { name: "Choose syntax", exact: true });
    const search = picker.getByRole("searchbox", { name: "Search syntax", exact: true });
    const options = picker.getByRole("option");
    const selector = document.getByRole("button", { name: "Syntax", exact: true });
    const tokens = document.locator(".syntax-keyword").filter({ hasText: /^fn$/ });
    const waitForFocus = (control) => page.waitForFunction((element) => element === document.activeElement, control);

    await file.click();
    await list.press("F4");
    await selector.waitFor();
    await syntax.click();
    await choose.click();
    await search.waitFor();
    assert.equal(await search.evaluate((element) => element === element.ownerDocument.activeElement), true);
    assert.deepEqual((await options.allTextContents()).slice(0, 2), ["Automatic", "Plain text"]);
    assert.equal(await picker.getByRole("listbox").evaluate((node) => node.scrollHeight > node.clientHeight), true);
    for (const [query, first] of [["PS1", "PowerShell"], [".ps1", "PowerShell"], ["csharp", "C#"], ["bash", "Shell"]]) {
      await search.fill(query);
      assert.equal(await options.first().textContent(), first);
    }
    await search.fill("no-such-language");
    await picker.getByText("No matching syntax", { exact: true }).waitFor();
    await search.press("Enter");
    assert.equal(await picker.isVisible(), true);
    await search.press("Escape");
    await picker.waitFor({ state: "hidden" });
    await waitForFocus(await syntax.elementHandle());
    await selector.click();
    await search.fill("Rust");
    await options.getByText("Rust", { exact: true }).click();
    await tokens.waitFor();
    assert.equal(await selector.textContent(), "Rust");
    await waitForFocus(await selector.elementHandle());
    const content = document.locator(".cm-content");
    await content.press("End");
    await page.keyboard.insertText(" // unsaved draft");
    await syntax.click();
    await bar.getByRole("menuitem", { name: "Plain text", exact: true }).click();
    assert.equal(await selector.textContent(), "Plain text");
    assert.match(await content.textContent(), /unsaved draft/);
    await tokens.waitFor({ state: "hidden" });
    await document.getByRole("button", { name: "Close document", exact: true }).click();
    await page.getByRole("button", { name: "Discard changes", exact: true }).click();

    await file.click();
    await list.press("F3");
    await selector.waitFor();
    await selector.click();
    await search.press("ArrowDown");
    await search.press("Enter");
    await picker.waitFor({ state: "hidden" });
    assert.equal(await selector.textContent(), "Plain text");
    await syntax.click();
    await choose.click();
    await search.fill(".ps1");
    await search.press("Enter");
    await picker.waitFor({ state: "hidden" });
    assert.equal(await selector.textContent(), "PowerShell");
    await syntax.click();
    await bar.getByRole("menuitem", { name: "Automatic", exact: true }).click();
    assert.match(await selector.textContent(), /Automatic/);
    await document.getByRole("button", { name: "Close document", exact: true }).click();

    for (const [name, mode] of [["vhost.conf", "Nginx"], ["example.com", "Plain text"]]) {
      await list.getByRole("option", { name: new RegExp("^" + name.replace(".", "\\.")) }).click();
      await list.press("F3");
      const local = page.getByRole("region", { name, exact: true });
      await local.getByText(`Automatic (${mode})`, { exact: true }).waitFor();
      if (mode === "Plain text") {
        await local.getByRole("button", { name: "Syntax", exact: true }).click();
        await search.fill("Nginx");
        await search.press("Enter");
      }
      await local.locator(".syntax-keyword").filter({ hasText: /^server$/ }).waitFor();
      await local.getByRole("button", { name: "Close document", exact: true }).click();
    }

    const right = page.getByRole("listbox", { name: "right files", exact: true });
    await right.press("Alt+F2");
    await page.locator("#right-pane .location-popup").getByRole("button", { name: "NetBox", exact: true }).click();
    await right.getByRole("option", { name: /^SSH fixture/ }).click();
    await right.press("Enter");
    await right.getByRole("option", { name: /^example\.com/ }).click();
    await right.press("F3");
    const site = page.getByRole("region", { name: "example.com", exact: true });
    for (const action of ["View", "Edit"]) {
      if (action === "Edit") await site.press("F6");
      await site.getByLabel(`${action} example.com`, { exact: true }).waitFor();
      await site.getByText("Automatic (Nginx)", { exact: true }).waitFor();
      await site.locator(".syntax-comment").filter({ hasText: /^# HTTPS$/ }).waitFor();
      assert.deepEqual(await site.locator(".syntax-keyword").allTextContents(), ["server", "listen", "return", "add_header"]);
      assert.deepEqual(await site.locator(".syntax-number").allTextContents(), ["443", "301"]);
      assert.equal((await site.locator(".syntax-property").allTextContents()).join(""), "$host$request_uri${host}");
      assert.deepEqual(await site.locator(".syntax-string").allTextContents(), ['"site: ', '#1"']);
    }
    await site.getByRole("button", { name: "Close document", exact: true }).click();

    const link = right.getByRole("option", { name: /^linked\.conf/ });
    const linkEditor = page.getByRole("region", { name: "linked.conf", exact: true });
    await link.click();
    await right.press("F4");
    const linkInput = linkEditor.getByLabel("Edit linked.conf", { exact: true });
    await linkInput.waitFor();
    await linkEditor.getByText("Automatic (Nginx)", { exact: true }).waitFor();
    await linkEditor.getByRole("button", { name: "Close document", exact: true }).click();
    await link.click({ button: "right" });
    await page.getByRole("menuitem", { name: /^Edit\b/ }).click();
    await linkInput.fill("server { listen 8080; }");
    await linkInput.press(primary + "+s");
    await linkEditor.getByRole("alert").getByText("The SSH file changed on the server. Reopen it before saving.", { exact: true }).waitFor();
    assert.match(await linkInput.textContent(), /listen 8080/);
    assert.deepEqual(await page.evaluate(() => window.linkSave.segments), ["etc", "nginx", "sites-enabled", "linked.conf"]);
    await linkEditor.getByRole("button", { name: "Close document", exact: true }).click();
    await page.getByRole("button", { name: "Discard changes", exact: true }).click();

    await page.getByRole("button", { name: "Locations for left pane", exact: true }).click();
    await pickSource(sourcePicker(page, "left"), "Home");
    const closeSource = (source) => source.getByRole("button", { name: "Close document", exact: true }).click();
    async function openSource(name, action) {
      await list.getByRole("option", { name: new RegExp("^" + name.replace(".", "\\.")) }).click();
      await list.press(action);
      return page.getByRole("region", { name, exact: true });
    }
    const batchTokens = [["keyword", /^echo$/], ["comment", /^rem Configure the fixture$/], ["string", /^"Failed"$/],
      ["property", /^%ERRORLEVEL%$/], ["property", /^%~dp0$/]];
    const samples = [
      ["test.sh", "Shell", [["property", /^\$value$/], ["string", /^"example"$/], ["keyword", /^if$/]], 0],
      ["test.sql", "SQL", [["keyword", /^SELECT$/], ["string", /^'record'$/], ["number", /^42$/]], 1],
      ["test.js", "JavaScript", [["property", /^owner$/], ["keyword", /^return$/], ["string", /^"inside_js"$/]], 2],
      ["test.html", "HTML", [["type", /^section$/], ["property", /^class$/], ["string", /^"outer"$/]], 2],
      ["test.bat", "Windows Batch", batchTokens.slice(0, 4), 0],
      ["uppercase.BAT", "Windows Batch", batchTokens.slice(0, 4), 0],
    ];
    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      await page.waitForFunction((theme) => document.documentElement.dataset.theme === theme, colorScheme);
      for (const action of ["F3", "F4"]) {
        for (const [name, mode, expected, blockCount] of samples) {
          const source = await openSource(name, action);
          await source.getByText(`Automatic (${mode})`, { exact: true }).waitFor();
          const colors = [];
          for (const [style, label] of expected) {
            const token = source.locator(".syntax-" + style).filter({ hasText: label }).first();
            await token.waitFor();
            colors.push(await token.evaluate((element) => getComputedStyle(element).color));
          }
          assert.equal(new Set(colors).size, colors.length);
          const fold = source.locator('[data-tooltip="Collapse code block"]:visible');
          const unfold = source.locator('[data-tooltip="Expand code block"]:visible');
          if (blockCount) {
            await fold.nth(blockCount - 1).waitFor();
            await fold.last().click();
            await source.locator(".cm-foldPlaceholder").waitFor();
            await unfold.click();
            await source.locator(".cm-foldPlaceholder").waitFor({ state: "hidden" });
            await fold.first().click();
            const lines = await source.locator(".cm-lineNumbers .cm-gutterElement:visible").allTextContents();
            assert.equal(lines.includes("2"), false);
            const member = name === "test.js" ? "inside_js" : name === "test.html" ? "inside_html" : "WHERE";
            await source.locator(".cm-content").press(primary + "+f");
            const query = source.getByRole("searchbox", { name: "Search text", exact: true });
            await query.fill(member);
            await query.press("Enter");
            await source.locator(".cm-foldPlaceholder").waitFor({ state: "hidden" });
          } else assert.equal(await fold.count(), 0);
          await closeSource(source);
        }
        const batch = await openSource("batch-source.txt", action);
        await batch.getByRole("button", { name: "Syntax", exact: true }).click();
        await search.fill(".bat");
        await picker.getByRole("option", { name: "Windows Batch", exact: true }).click();
        for (const [style, label] of batchTokens) await batch.locator(".syntax-" + style).filter({ hasText: label }).first().waitFor();
        await closeSource(batch);
      }
    }

    const edited = await openSource("test.js", "F4");
    const editableSource = edited.locator(".cm-content");
    await edited.getByText("Automatic (JavaScript)", { exact: true }).waitFor();
    await editableSource.press(primary + "+Home");
    await editableSource.press("End");
    const delimiters = edited.locator(".cm-matchingBracket");
    await delimiters.nth(1).waitFor();
    assert.deepEqual(await delimiters.allTextContents(), ["{", "}"]);
    assert.equal(await delimiters.last().evaluate((mark) => mark.closest(".cm-line").textContent), "}");
    await editableSource.press(primary + "+Shift+m");
    await edited.getByText(/^Ln 5, Col [12]$/).waitFor();
    await editableSource.press("ArrowUp");
    await editableSource.press("Home");
    await editableSource.press("ArrowUp");
    for (let index = 0; index < 9; index++) await editableSource.press("ArrowRight");
    const selection = () => page.evaluate(() => window.getSelection().toString());
    await editableSource.press(primary + "+i");
    const firstRange = await selection();
    await editableSource.press(primary + "+i");
    const nextRange = await selection();
    assert.ok(firstRange && nextRange.includes(firstRange) && nextRange.length > firstRange.length, JSON.stringify({ firstRange, nextRange }));
    await edited.getByRole("button", { name: "Editor options", exact: true }).click();
    const editorOptions = page.getByRole("dialog", { name: "Options", exact: true });
    await editorOptions.getByRole("button", { name: "Keyboard shortcuts", exact: true }).click();
    await editorOptions.getByRole("button", { name: /^Change (Ctrl\+I|⌘I) for Expand selection$/ }).click();
    await editorOptions.locator("[data-shortcut-capture]").press("Control+Alt+i");
    await editorOptions.getByRole("button", { name: "Done", exact: true }).click();
    await editorOptions.waitFor({ state: "hidden" });
    await editableSource.press("ArrowRight");
    await editableSource.press(primary + "+i");
    assert.equal(await selection(), "");
    await editableSource.press("Control+Alt+i");
    assert.ok(await selection());
    await edited.locator('[data-tooltip="Collapse code block"]:visible').first().click();
    await editableSource.press(primary + "+a");
    await page.evaluate(() => { window.isTauri = true; });
    await editableSource.press(primary + "+c");
    await page.waitForFunction(() => window.copiedSyntax?.includes('owner: "inside_js"'));
    await page.evaluate(() => { window.isTauri = false; });
    await editableSource.press(primary + "+End");
    await page.keyboard.insertText("\n// retained");
    await editableSource.press(primary + "+s");
    await page.waitForFunction(() => window.savedSyntax?.name === "test.js");
    const saved = await page.evaluate(() => window.savedSyntax.text);
    assert.match(saved, /owner: "inside_js"/);
    assert.match(saved, /\n\/\/ retained$/);
    await closeSource(edited);

    async function followReference(source, line, name) {
      const point = await source.locator(".cm-line").nth(line - 1).evaluate((element, name) => {
        const position = element.textContent.indexOf(name) + 1;
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        let offset = 0;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const length = node.textContent.length;
          if (offset + length <= position) { offset += length; continue; }
          const range = document.createRange();
          range.setStart(node, position - offset);
          range.setEnd(node, position - offset + 1);
          const box = range.getBoundingClientRect();
          return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        }
        throw new Error("Reference was not rendered.");
      }, name);
      await page.keyboard.down("Control");
      try { await page.mouse.click(point.x, point.y); }
      finally { await page.keyboard.up("Control"); }
    }
    const caller = await openSource("caller.ts", "F4");
    const callerSource = caller.locator(".cm-content");
    await caller.getByRole("button", { name: "Symbols", exact: true }).click();
    const symbols = caller.getByRole("complementary", { name: "Symbols", exact: true });
    await symbols.getByRole("button", { name: "inner", exact: true }).click();
    await caller.getByText("Ln 2, Col 10", { exact: true }).waitFor();
    await callerSource.press(primary + "+Home");
    await followReference(caller, 3, "inner");
    await caller.getByText("Ln 2, Col 10", { exact: true }).waitFor();
    await followReference(caller, 2, "target");
    const target = page.getByRole("region", { name: "utils.ts", exact: true });
    await target.getByText("Ln 1, Col 17", { exact: true }).waitFor();
    await target.getByRole("complementary", { name: "Symbols", exact: true }).getByRole("button", { name: "target", exact: true }).waitFor();
    await target.locator(".cm-content").press("Alt+ArrowLeft");
    await caller.getByText("Ln 2, Col 10", { exact: true }).waitFor();
    await callerSource.press("Alt+ArrowLeft");
    await caller.getByText("Ln 1, Col 1", { exact: true }).waitFor();
    await followReference(caller, 4, "missingReference");
    await caller.getByText("No source target found.", { exact: true }).waitFor();
    await callerSource.press(primary + "+End");
    await page.keyboard.insertText("\nclass Draft { updated() {} }");
    const draft = symbols.locator("li").filter({ has: page.getByRole("button", { name: "Draft", exact: true }) });
    await draft.getByRole("button", { name: "updated", exact: true }).click();
    await caller.getByText("Ln 5, Col 15", { exact: true }).waitFor();
    await closeSource(caller);
    await page.getByRole("button", { name: "Discard changes", exact: true }).click();
    await page.getByRole("button", { name: "Edit utils.ts", exact: true }).click();
    await target.waitFor();
    await closeSource(target);

    const consumer = await openSource("Consumer.cs", "F4");
    const consumerSource = consumer.locator(".cm-content");
    const consumerSymbols = consumer.getByRole("complementary", { name: "Symbols", exact: true });
    await consumerSymbols.locator("li").filter({ has: page.getByRole("button", { name: "Consumer", exact: true }) })
      .getByRole("button", { name: "Read", exact: true }).waitFor();
    await consumerSymbols.getByRole("button", { name: "Read", exact: true }).click();
    await consumerSource.press("ArrowRight");
    await consumerSource.press("Control+Alt+i");
    await page.waitForFunction(() => window.getSelection().toString() === "Read");
    await consumerSource.press("Control+Alt+i");
    await page.waitForFunction(() => window.getSelection().toString().includes("return worker.Run()"));
    await followReference(consumer, 3, "Run");
    const implementations = page.getByRole("dialog", { name: "Choose implementation", exact: true });
    await implementations.getByRole("button", { name: /WorkerOne\.cs/ }).waitFor();
    await implementations.getByRole("button", { name: /WorkerTwo\.cs/ }).click();
    const implementation = page.getByRole("region", { name: "WorkerTwo.cs", exact: true });
    await implementation.getByText(/^Ln 1, Col [1-9]/).waitFor();
    await implementation.locator(".cm-content").press("Alt+ArrowLeft");
    await consumerSource.waitFor();
    await consumer.getByRole("button", { name: "Close symbols", exact: true }).click();
    await closeSource(consumer);
    if (await implementation.isVisible()) await closeSource(implementation);

    const problems = (source) => source.getByRole("region", { name: "Problems", exact: true });
    for (const [name, valid] of [
      ["broken.html", '<div id="label"><b>value</b></div>'],
      ["broken.js", "function fixed() {}"],
      ["broken.ts", "const value: number = 7;"],
      ["broken.cmd", "@echo off\ngoto Missing\n:finished\nexit /b\n:missing"],
    ]) {
      const source = await openSource(name, "F4");
      if (!await problems(source).isVisible()) await source.getByRole("button", { name: "Problems", exact: true }).click();
      const panel = problems(source);
      const finding = panel.getByRole("listitem").first().getByRole("button");
      await finding.getByText("Error", { exact: true }).waitFor();
      await source.locator(".editor-finding").first().waitFor();
      const location = await finding.getByText(/^Ln \d+, Col \d+$/).textContent();
      await finding.click();
      await source.locator(".document-status").getByText(location, { exact: true }).waitFor();
      await source.locator(".cm-content").fill(valid);
      await panel.getByText("No problems found.", { exact: true }).waitFor();
      await source.locator(".editor-finding").first().waitFor({ state: "hidden" });
      await closeSource(source);
      await page.getByRole("button", { name: "Discard changes", exact: true }).click();
    }

    const optional = await openSource("broken.sh", "F4");
    const optionalPanel = problems(optional);
    await optionalPanel.getByText("Enable ShellCheck in Editor options.", { exact: true }).waitFor();
    await page.evaluate(() => { window.analysisFailure = "Install ShellCheck to check shell scripts."; });
    await optional.getByRole("button", { name: "Editor options", exact: true }).click();
    await editorOptions.getByRole("checkbox", { name: "Enable ShellCheck", exact: true }).check();
    await editorOptions.getByRole("checkbox", { name: "Enable Roslyn diagnostics", exact: true }).check();
    await editorOptions.getByRole("button", { name: "Done", exact: true }).click();
    await optionalPanel.getByText("Install ShellCheck to check shell scripts.", { exact: true }).waitFor();
    const editableScript = optional.locator(".cm-content");
    await page.evaluate(() => { window.analysisFailure = ""; window.delayShellCheck = true; });
    await editableScript.fill("#!/bin/sh\necho $NAME\n");
    await page.waitForFunction(() => !!window.finishOldAnalysis);
    await page.evaluate(() => { window.delayShellCheck = false; });
    await editableScript.fill('#!/bin/sh\necho "$NAME"');
    await optionalPanel.getByText("No problems found.", { exact: true }).waitFor();
    await page.evaluate(() => window.finishOldAnalysis());
    assert.equal(await optional.locator(".editor-finding").count(), 0);
    await editableScript.fill("#!/bin/sh\necho $NAME");
    await optionalPanel.getByText(/^SC2086/).waitFor();
    await optional.locator('.editor-finding[data-severity="warning"]').waitFor();
    await closeSource(optional);
    const roslyn = await openSource("broken.cs", "F4");
    await problems(roslyn).getByText(/^CS1026/).waitFor();
    await roslyn.locator(".cm-content").fill("class Fixture { void Read() { } }");
    await problems(roslyn).getByText("No problems found.", { exact: true }).waitFor();
    await closeSource(roslyn);
    await page.getByRole("button", { name: "Discard changes", exact: true }).click();

    for (const name of ["empty.js", "unfinished.html"]) {
      const source = await openSource(name, "F3");
      await source.locator(".cm-editor").waitFor();
      assert.equal(await source.locator('[data-tooltip="Collapse code block"]:visible').count(), 0);
      await closeSource(source);
    }
    const paged = await openSource("paged.sql", "F3");
    await paged.getByText("Automatic (SQL)", { exact: true }).waitFor();
    const knownFold = paged.locator('[data-tooltip="Collapse code block"]:visible');
    await knownFold.first().waitFor();
    assert.equal(await knownFold.count(), 1);
    await knownFold.click();
    await paged.getByRole("button", { name: "Search", exact: true }).click();
    const largeQuery = paged.getByRole("searchbox", { name: "Search text", exact: true });
    await largeQuery.fill("outside_buffer");
    await largeQuery.press("Enter");
    await paged.locator(".cm-content").getByText(/outside_buffer/).waitFor();
    await paged.getByRole("button", { name: "Syntax", exact: true }).click();
    await picker.getByRole("option", { name: "Plain text", exact: true }).click();
    await paged.locator(".cm-foldGutter").waitFor({ state: "hidden" });
    await closeSource(paged);

    async function openDocumentMenu(surface, name) {
      await surface.getByRole("menuitem", { name, exact: true }).click();
      const menu = surface.getByRole("menu", { name, exact: true });
      await menu.waitFor();
      return menu;
    }
    const checkMenuSize = (menu) => menu.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const hints = [...element.querySelectorAll("kbd")].map((hint) => hint.getBoundingClientRect());
      const withinWindow = box.left >= 4 && box.right <= innerWidth - 4;
      const aligned = hints.every((hint) => Math.abs(hint.right - hints[0].right) <= 1);
      const hasOverlap = [...element.querySelectorAll("button")].some((row) => {
        const label = row.querySelector(".menu-entry-label");
        const hint = row.querySelector("kbd");
        return label && hint && label.getBoundingClientRect().right > hint.getBoundingClientRect().left;
      });
      return { width: box.width, withinWindow, aligned, hasOverlap, trailing: hints.length && box.right - hints[0].right };
    });
    const viewer = await openSource("test.js", "F3");
    const viewerEditMenu = await openDocumentMenu(viewer, "Edit");
    const viewerEditSize = await checkMenuSize(viewerEditMenu);
    assert.ok(viewerEditSize.withinWindow && viewerEditSize.aligned && !viewerEditSize.hasOverlap, JSON.stringify(viewerEditSize));
    assert.ok(viewerEditSize.trailing <= 17, JSON.stringify(viewerEditSize));
    await page.keyboard.press("Escape");
    const plainMenu = await openDocumentMenu(viewer, "Syntax");
    assert.ok((await checkMenuSize(plainMenu)).width < viewerEditSize.width);
    await page.keyboard.press("Escape");
    await closeSource(viewer);

    const menuEditor = await openSource("test.js", "F4");
    await menuEditor.getByRole("button", { name: "Editor options", exact: true }).click();
    await editorOptions.getByRole("button", { name: "Keyboard shortcuts", exact: true }).click();
    await editorOptions.getByRole("button", { name: /^Change (Ctrl\+C|⌘C) for Copy document selection$/ }).click();
    await editorOptions.locator("[data-shortcut-capture]").press("Control+Alt+Shift+Backspace");
    await editorOptions.getByRole("button", { name: /^Remove (Ctrl\+A|⌘A) from Select all document text$/ }).click();
    await editorOptions.getByRole("button", { name: "Done", exact: true }).click();
    const editMenu = await openDocumentMenu(menuEditor, "Edit");
    assert.match(await editMenu.getByRole("menuitem", { name: "Copy", exact: true }).locator("kbd").textContent(), /Backspace/);
    assert.equal(await editMenu.getByRole("menuitem", { name: "Select all", exact: true }).locator("kbd").count(), 0);
    const editSize = await checkMenuSize(editMenu);
    assert.ok(editSize.withinWindow && editSize.aligned && !editSize.hasOverlap && editSize.width > viewerEditSize.width, JSON.stringify(editSize));
    await page.keyboard.press("Escape");

    await page.evaluate(() => {
      const key = "dirlume.preferences.v1";
      localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)), language: "uk" }));
    });
    await page.setViewportSize({ width: 360, height: 620 });
    await page.reload();
    const localized = await openDocumentMenu(menuEditor, "Редагувати");
    const narrowSize = await checkMenuSize(localized);
    assert.ok(narrowSize.withinWindow && narrowSize.aligned && !narrowSize.hasOverlap, JSON.stringify(narrowSize));
    console.log("Verified content-sized document menus, right-aligned and remapped shortcuts, and localized narrow layouts.");

    console.log("Verified automatic Nginx highlighting in the SFTP viewer and editor.");
    console.log("Verified syntax selection, visible token colors, nested folds, original line numbers, and whole-file search.");
    console.log("Verified code navigation, draft symbols, remapped selection, live diagnostics, optional analyzer status, and rejection of stale results.");
    await testIdentifierRoles(browser);
    await testJsonFormat(browser);
    await testTextContextMenu(browser);
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  for (const agent of ["Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "Mozilla/5.0 (X11; Linux x86_64)"]) await testSyntaxMenu(agent);
}

import assert from "node:assert/strict";
import { resolve } from "node:path";

export async function testJsonFormat(browser) {
  const page = await browser.newPage({ viewport: { width: 790, height: 610 } });
  page.setDefaultTimeout(10000);
  const original = String.raw`{"id":9007199254740993123,"id":-0,"escaped":"\u0041 \" , {","values":[1.20e+02,{"nested":[]}]}`;
  const formatted = [
    "{", '  "id": 9007199254740993123,', '  "id": -0,', String.raw`  "escaped": "\u0041 \" , {",`,
    '  "values": [', "    1.20e+02,", "    {", '      "nested": []', "    }", "  ]", "}",
  ].join("\n");
  const modified = original.replace("-0", "1E-10");
  try {
    await page.route("http://dirlume.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
    });
    await page.addInitScript(({ original }) => {
      const path = /Windows/.test(navigator.userAgent) ? "C:\\fixture" : "/fixture";
      const files = { "data.json": original, "invalid.json": '{"missing":}', "notes.txt": "Plain text", "paged.json": "" };
      const pages = ['{"page":1,\n', '"next":2}\n'];
      const pageInfo = { id: 55, encoding: "utf8", length: 10 * 1024 * 1024, pageCount: pages.length };
      const preferencesKey = "dirlume.preferences.v1";
      if (!localStorage.getItem(preferencesKey)) localStorage.setItem(preferencesKey, JSON.stringify({ bindingDefaults: 14,
        activeShortcutScheme: "fixture", shortcutSchemes: [{ id: "fixture", name: "Fixture keys",
          bindings: { documentFormatJson: ["Ctrl+Alt+J"] } }] }));
      window.jsonSaves = [];
      window.__TAURI_INTERNALS__ = {
        transformCallback: () => 1,
        invoke: async (command, args) => {
          if (command === "locations" || command === "user_folders") return [{ label: "Home", path, userFolder: true }];
          if (command === "file_icons") return args.items.map(() => null);
          if (command === "list_directory") return { path, parent: null, omitted: 0, entries: Object.entries(files).map(([name, text]) =>
            ({ name, size: name === "paged.json" ? pageInfo.length : text.length, directory: false, hidden: false,
              link: false, modified: null })) };
          if (command === "read_text") return { text: files[args.name], encoding: "utf8" };
          if (command === "open_local_text_pages") return args.name === "paged.json" ? pageInfo : null;
          if (command === "read_text_window") return pages.slice(args.start, args.start + args.count)
            .map((text, offset) => ({ text, firstLine: args.start + offset + 1 }));
          if (command === "read_bytes") return { data: [123, 125], length: 2 };
          if (command === "save_text") {
            window.jsonSaves.push({ name: args.name, text: args.text });
            files[args.name] = args.text;
          }
          return null;
        },
      };
    }, { original });
    await page.goto("http://dirlume.test/");
    const pane = page.locator("#left-files");
    const open = async (name, key) => {
      await pane.locator(`[data-tooltip=${JSON.stringify(name)}]`).click();
      await pane.press(key);
      const doc = page.getByRole("region", { name, exact: true });
      await doc.locator(".cm-content").waitFor();
      return doc;
    };
    const button = (scope, name) => scope.getByRole("button", { name, exact: true });
    const contents = async (doc) => (await doc.locator(".cm-line").allTextContents()).join("\n");
    const close = (doc) => button(doc, "Close document").click();
    const menubar = (doc) => doc.getByRole("menubar", { name: "Document menu", exact: true });
    const item = (menu, name) => menu.getByRole("menuitem", { name, exact: true });
    const openMenu = async (doc, name, keyboard = false) => {
      const trigger = item(menubar(doc), name);
      if (keyboard) await trigger.press("Enter");
      else await trigger.click();
      const menu = menubar(doc).getByRole("menu", { name, exact: true });
      await menu.waitFor();
      return menu;
    };
    const formatName = "Format JSON";
    const originalName = "Show original JSON";
    const format = async (doc, name = formatName, keyboard = false) => {
      const menu = await openMenu(doc, "Edit", keyboard);
      const command = item(menu, name);
      if (keyboard) await command.press("Enter");
      else await command.click();
      await menu.waitFor({ state: "hidden" });
    };
    const assertNoFormat = async (doc, menuName) => {
      const menu = await openMenu(doc, menuName);
      assert.equal(await item(menu, formatName).count(), 0);
      assert.equal(await item(menu, originalName).count(), 0);
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
    };
    const primary = await page.evaluate(() => /Macintosh/i.test(navigator.userAgent) ? "Meta" : "Control");
    let doc = await open("data.json", "F3");
    const edit = await openMenu(doc, "Edit", true);
    assert.equal(await item(menubar(doc), "Selection").count(), 0);
    assert.equal(await item(edit, "Copy").locator("kbd").count(), 1);
    assert.equal(await item(edit, "Select all").locator("kbd").count(), 1);
    assert.equal(await edit.getByRole("separator").count(), 1);
    assert.deepEqual(await edit.locator("[role=menuitem], [role=separator]").evaluateAll((elements) =>
      elements.map((element) => element.querySelector(".menu-entry-label")?.textContent ?? "separator")),
      ["Copy", "Select all", "separator", formatName]);
    assert.match(await item(edit, formatName).locator("kbd").textContent(), /J/i);
    await item(edit, formatName).press("Enter");
    assert.equal(await contents(doc), formatted);
    assert.ok(await doc.locator(".syntax-number").filter({ hasText: "9007199254740993123" }).count());
    assert.equal(await button(doc, originalName).count(), 0);
    await assertNoFormat(doc, "Syntax");
    await format(doc, originalName);
    assert.equal(await contents(doc), original);
    assert.equal(await button(doc, formatName).count(), 0);
    await doc.locator(".cm-content").press("Control+Alt+j");
    assert.equal(await contents(doc), formatted);
    await button(doc, "Hex").click();
    assert.equal(await item(menubar(doc), "Syntax").count(), 0);
    await assertNoFormat(doc, "Edit");
    await close(doc);
    assert.deepEqual(await page.evaluate(() => window.jsonSaves), []);

    doc = await open("data.json", "F4");
    assert.equal(await contents(doc), original);
    await doc.locator(".cm-content").fill(modified);
    await assertNoFormat(doc, "Syntax");
    await format(doc);
    const expected = formatted.replace("-0", "1E-10");
    assert.equal(await contents(doc), expected);
    assert.deepEqual(await page.evaluate(() => window.jsonSaves), []);
    await doc.locator(".cm-content").press(`${primary}+z`);
    assert.equal(await contents(doc), modified);
    await format(doc);
    await doc.locator(".cm-content").press(`${primary}+s`);
    await page.waitForFunction(() => window.jsonSaves.length === 1);
    assert.deepEqual(await page.evaluate(() => window.jsonSaves), [{ name: "data.json", text: expected }]);
    await close(doc);

    doc = await open("invalid.json", "F3");
    await page.setViewportSize({ width: 420, height: 610 });
    await format(doc, formatName, true);
    await doc.getByRole("alert").filter({ hasText: "Invalid JSON." }).waitFor();
    assert.equal(await contents(doc), '{"missing":}');
    await close(doc);

    doc = await open("notes.txt", "F3");
    await assertNoFormat(doc, "Edit");
    await close(doc);

    doc = await open("paged.json", "F3");
    await assertNoFormat(doc, "Syntax");
    await format(doc, formatName, true);
    await doc.getByRole("alert").filter({ hasText: "JSON formatting requires the whole document." }).waitFor();

    await page.evaluate(() => {
      const key = "dirlume.preferences.v1";
      const saved = JSON.parse(localStorage.getItem(key));
      const scheme = saved.shortcutSchemes.find(({ id }) => id === saved.activeShortcutScheme);
      scheme.bindings.documentFormatJson = [];
      localStorage.setItem(key, JSON.stringify(saved));
    });
    await close(doc);
    await page.reload();
    doc = await open("data.json", "F3");
    await doc.locator(".cm-content").press("Control+Alt+j");
    assert.equal(await contents(doc), original);
    const disabled = await openMenu(doc, "Edit");
    assert.equal(await item(disabled, formatName).locator("kbd").count(), 0);
    await item(disabled, formatName).click();
    assert.equal(await contents(doc), formatted);
    console.log("Verified JSON commands in Edit, read-only formatting and restoration, Undo, Save, invalid and paged text, and configurable shortcuts.");
  } finally {
    await page.close();
  }
}

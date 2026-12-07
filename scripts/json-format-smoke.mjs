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
      const files = { "data.json": original, "invalid.json": '{"missing":}' };
      window.jsonSaves = [];
      window.__TAURI_INTERNALS__ = {
        transformCallback: () => 1,
        invoke: async (command, args) => {
          if (command === "locations" || command === "user_folders") return [{ label: "Home", path, userFolder: true }];
          if (command === "file_icons") return args.items.map(() => null);
          if (command === "list_directory") return { path, parent: null, omitted: 0, entries: Object.entries(files).map(([name, text]) =>
            ({ name, size: text.length, directory: false, hidden: false, link: false, modified: null })) };
          if (command === "read_text") return { text: files[args.name], encoding: "utf8" };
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
    let doc = await open("data.json", "F3");
    await button(doc, "Format JSON").press("Enter");
    await button(doc, "Show original JSON").waitFor();
    assert.equal(await contents(doc), formatted);
    assert.ok(await doc.locator(".syntax-number").filter({ hasText: "9007199254740993123" }).count());
    await button(doc, "Show original JSON").click();
    assert.equal(await contents(doc), original);
    await button(doc, "Format JSON").click();
    await close(doc);
    assert.deepEqual(await page.evaluate(() => window.jsonSaves), []);

    doc = await open("data.json", "F4");
    assert.equal(await contents(doc), original);
    await doc.locator(".cm-content").fill(modified);
    await button(doc, "Format JSON").click();
    const expected = formatted.replace("-0", "1E-10");
    assert.equal(await contents(doc), expected);
    assert.deepEqual(await page.evaluate(() => window.jsonSaves), []);
    await doc.locator(".cm-content").press("Control+z");
    assert.equal(await contents(doc), modified);
    await button(doc, "Format JSON").click();
    await doc.locator(".cm-content").press("Control+s");
    await page.waitForFunction(() => window.jsonSaves.length === 1);
    assert.deepEqual(await page.evaluate(() => window.jsonSaves), [{ name: "data.json", text: expected }]);
    await close(doc);

    doc = await open("invalid.json", "F3");
    await page.setViewportSize({ width: 420, height: 610 });
    const menu = doc.getByRole("menubar", { name: "Document menu" });
    await menu.getByRole("menuitem", { name: "Syntax", exact: true }).press("Enter");
    await page.getByRole("menuitem", { name: "Format JSON", exact: true }).press("Enter");
    await doc.getByRole("alert").filter({ hasText: "Invalid JSON." }).waitFor();
    assert.equal(await contents(doc), '{"missing":}');
    await close(doc);
    console.log("Verified read-only JSON formatting, exact number and string spelling, unsaved editor input, Undo, explicit Save, and invalid JSON.");
  } finally {
    await page.close();
  }
}

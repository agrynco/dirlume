import assert from "node:assert/strict";
import { resolve } from "node:path";

export async function testTextContextMenu(browser, mac = false) {
  const page = await browser.newPage({ viewport: { width: 980, height: 730 },
    userAgent: mac ? "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" : undefined });
  page.setDefaultTimeout(10000);
  const modifier = mac ? "Meta" : "Control";
  try {
    await page.route("http://dirlume.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
    });
    await page.addInitScript(() => {
      const path = /Windows/.test(navigator.userAgent) ? "C:\\project" : "/project";
      const files = {
        "plain.txt": "alpha beta",
        "guide.md": "A **Markdown** selection.",
        "package.json": "{}",
        "caller.ts": 'import { shared } from "./helpers.js";\nconst other = 0;\nshared("original");\n// shared in a comment',
        "helpers.js": "export function shared(text) { return text; }",
        "second.js": 'import { shared } from "./helpers.js";\nshared("project");',
        "unrelated.ts": 'export function shared() { return "unrelated"; }\nshared();',
        "Fixture.csproj": "<Project />",
        "Consumer.cs": "namespace Demo;\nclass Consumer { int Use(IWorker worker) { return worker.Run(); } }",
        "Api.cs": "namespace Demo;\ninterface IWorker { int Run(); }",
        "Worker.cs": "namespace Demo;\nclass Worker : IWorker { public int Run() => 1; }",
        "Related.cs": "namespace Demo;\nclass Related { int Call(IWorker worker) { return worker.Run(); } }",
        "Unrelated.cs": "namespace Demo;\nclass Unrelated { int Run() => 3; int Call() => Run(); }",
      };
      window.testClipboard = "";
      window.projectListings = 0;
      Object.defineProperty(navigator, "clipboard", { value: {
        readText: async () => window.testClipboard,
        writeText: async (text) => { window.testClipboard = text; },
      } });
      window.__TAURI_INTERNALS__ = {
        transformCallback: () => 1,
        invoke: async (command, args) => {
          if (command === "locations" || command === "user_folders") return [{ label: "Home", path, userFolder: true }];
          if (command === "file_icons") return args.items.map(() => null);
          if (command === "list_directory") {
            window.projectListings++;
            return { path, parent: null, omitted: 0, entries: Object.entries(files).map(([name, text]) =>
              ({ name, size: text.length, directory: false, hidden: false, link: false, modified: null })) };
          }
          if (command === "read_text") return { text: files[args.name], encoding: "utf8" };
          if (command === "clipboard_text") return window.testClipboard;
          if (command === "copy_path") window.testClipboard = args.path;
          return null;
        },
      };
    });
    await page.goto("http://dirlume.test/");
    const pane = page.locator("#left-files");
    const document = (name) => page.getByRole("region", { name, exact: true });
    const open = async (name, key) => {
      await pane.locator(`[data-tooltip=${JSON.stringify(name)}]`).click();
      await pane.press(key);
      await document(name).waitFor();
      return document(name);
    };
    const menu = page.getByRole("menu", { name: "Text actions", exact: true });
    const item = (name) => menu.getByRole("menuitem", { name, exact: true });
    const clipboard = () => page.evaluate(() => window.testClipboard);
    const content = (doc) => doc.locator(".cm-content");
    const plainText = (doc) => doc.locator(".cm-line").first();
    const close = (doc) => doc.getByRole("button", { name: "Close document", exact: true }).click();
    let doc = await open("plain.txt", "F4");
    await content(doc).press("Shift+F10");
    assert.equal(await item("Copy").isDisabled(), true);
    assert.equal(await item("Cut").isDisabled(), true);
    assert.equal(await item("Paste").isEnabled(), true);
    await page.keyboard.press("Escape");
    await content(doc).press(modifier + "+a");
    await plainText(doc).click({ button: "right", position: { x: 14, y: 5 } });
    await item("Copy").click();
    assert.equal(await clipboard(), "alpha beta");
    await content(doc).press("Shift+F10");
    await item("Cut").click();
    await page.waitForFunction(() => document.querySelector(".text-window:not([hidden]) .cm-line")?.textContent === "");
    await content(doc).press(modifier + "+z");
    assert.equal(await plainText(doc).textContent(), "alpha beta");
    await content(doc).press(modifier + "+a");
    await page.evaluate(() => { window.testClipboard = "<em>plain text</em>"; });
    await content(doc).press("Shift+F10");
    await item("Paste").click();
    await plainText(doc).getByText("<em>plain text</em>", { exact: true }).waitFor();
    await content(doc).press(modifier + "+z");
    assert.equal(await plainText(doc).textContent(), "alpha beta");
    await close(doc);

    doc = await open("plain.txt", "F3");
    await plainText(doc).click();
    await page.keyboard.press(modifier + "+a");
    await plainText(doc).click({ button: "right", position: { x: 14, y: 5 } });
    assert.deepEqual(await menu.getByRole("menuitem").allTextContents().then((items) => items.map((text) => text.split(/Ctrl|⌘/)[0])), ["Copy"]);
    await item("Copy").press("Enter");
    assert.equal(await clipboard(), "alpha beta");
    await close(doc);

    doc = await open("guide.md", "F3");
    const markdown = doc.locator(".markdown-content p").first();
    await markdown.evaluate((paragraph) => {
      const range = paragraph.ownerDocument.createRange();
      range.selectNodeContents(paragraph);
      const selection = paragraph.ownerDocument.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await markdown.click({ button: "right", position: { x: 6, y: 6 } });
    const markdownMenu = page.getByRole("menu", { name: "Markdown selection", exact: true });
    await markdownMenu.getByRole("menuitem", { name: "Copy", exact: true }).waitFor();
    await markdownMenu.getByRole("menuitem", { name: "Bookmark selection", exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await close(doc);

    async function wordPoint(line, word) {
      return line.evaluate((element, word) => {
        let index = element.textContent.indexOf(word) + 1;
        const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        for (let node; node = walker.nextNode();) {
          if (index >= node.length) { index -= node.length; continue; }
          const range = element.ownerDocument.createRange();
          range.setStart(node, index);
          range.setEnd(node, index + 1);
          const bounds = range.getBoundingClientRect();
          return { x: (bounds.left + bounds.right) / 2, y: (bounds.top + bounds.bottom) / 2 };
        }
        throw new Error("The word is unavailable.");
      }, word);
    }
    async function rightClick(line, word) {
      const { x, y } = await wordPoint(line, word);
      await page.mouse.click(x, y, { button: "right" });
    }
    const line = (doc, text) => doc.locator(".cm-line").filter({ hasText: text });
    doc = await open("caller.ts", "F4");
    const invocation = line(doc, 'shared("original")');
    const cursor = () => content(doc).evaluate((node) => getComputedStyle(node).cursor);
    const { x, y } = await wordPoint(invocation, "shared");
    const listings = await page.evaluate(() => window.projectListings);
    await page.mouse.move(x, y);
    await page.keyboard.down(modifier);
    assert.equal(await cursor(), "pointer");
    await page.keyboard.up(modifier);
    assert.notEqual(await cursor(), "pointer");
    for (const [row, name] of [[invocation, "original"], [line(doc, "// shared"), "shared"]]) {
      const point = await wordPoint(row, name);
      await page.mouse.move(point.x, point.y);
      await page.keyboard.down(modifier);
      assert.notEqual(await cursor(), "pointer");
      await page.keyboard.up(modifier);
    }
    assert.equal(await page.evaluate(() => window.projectListings), listings);
    await line(doc, "const other").click();
    await rightClick(invocation, "shared");
    await item("Go to definition").click();
    await content(document("helpers.js")).waitFor();
    await content(document("helpers.js")).press("Alt+ArrowLeft");
    await document("caller.ts").waitFor();
    const draft = (await content(doc).innerText()).replace("original", "draft");
    await content(doc).fill(draft);
    await rightClick(line(doc, "const other"), "other");
    await item("Find usages").click();
    await doc.getByText("No usages found.", { exact: true }).waitFor();
    await rightClick(line(doc, 'shared("draft")'), "shared");
    await item("Find usages").click();
    const usages = page.getByRole("dialog", { name: "Find usages", exact: true });
    await usages.getByText('shared("draft");', { exact: true }).waitFor();
    await usages.getByText('shared("project");', { exact: true }).waitFor();
    assert.equal(await usages.getByText("unrelated.ts", { exact: false }).count(), 0);
    await usages.getByRole("button", { name: /second.js, line 2/ }).click();
    await document("second.js").waitFor();
    await close(document("second.js"));
    await close(doc);
    await page.getByRole("button", { name: "Discard changes", exact: true }).click();

    doc = await open("Consumer.cs", "F4");
    const call = line(doc, "return worker.Run()");
    await rightClick(call, "Run");
    await item("Go to implementation").click();
    await document("Worker.cs").waitFor();
    await content(document("Worker.cs")).press("Alt+ArrowLeft");
    await document("Consumer.cs").waitFor();
    await rightClick(call, "Run");
    await item("Find usages").click();
    await usages.getByRole("button", { name: /Consumer.cs, line 2/ }).waitFor();
    await usages.getByRole("button", { name: /Related.cs, line 2/ }).waitFor();
    assert.equal(await usages.getByText("Unrelated.cs", { exact: false }).count(), 0);
    await page.keyboard.press("Escape");
    await rightClick(call, "Run");
    await item("Go to definition").click();
    await document("Api.cs").waitFor();
    console.log("Verified text context menus, clipboard, Undo, static navigation across C#, JavaScript and TypeScript, and immediate modifier cursor changes.");
  } finally {
    await page.close();
  }
}

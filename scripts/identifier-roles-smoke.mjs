import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { resolve } from "node:path";

const source = `// A comment with a unicode character: é
interface IWork {}
struct Point {}
enum Mode { Ready }
record Row(int Key);
delegate Point Make<TArg>(TArg input);
class Worker<TValue> : IWork {
  const int Limit = 2;
  Point field;
  Point Property { get; }
  Mode Run(TValue value) {
    Point local = field;
    return Mode.Ready;
  }
  Mode Again(TValue value) { return Run(value); }
}`;

export async function testIdentifierRoles(browser) {
  const page = await browser.newPage({ viewport: { width: 1050, height: 780 }, colorScheme: "light" });
  page.setDefaultTimeout(10000);
  try {
    await page.route("http://dirlume.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
    });
    await page.addInitScript((source) => {
      const files = { "symbols.cs": source, "symbols.md": "```csharp\n" + source + "\n```\n" };
      const path = /Windows/.test(navigator.userAgent) ? "C:\\fixture" : "/fixture";
      localStorage.setItem("dirlume.preferences.v1", JSON.stringify({ theme: "system", systemLightScheme: "custom:roles", schemes: [{
        id: "roles", name: "Role colors", base: "light", fonts: {}, colors: {
          "identifier-class": "#294e76", "editor-identifier-class": "#742c4d", "identifier-interface": "#31683c",
        },
      }] }));
      window.__TAURI_INTERNALS__ = {
        transformCallback: () => 1,
        invoke: async (command, args) => {
          if (command === "locations" || command === "user_folders") return [{ label: "Home", path, userFolder: true }];
          if (command === "list_directory") return { path, parent: null, omitted: 0, entries: Object.entries(files).map(([name, text]) =>
            ({ name, size: text.length, directory: false, link: false, hidden: false, modified: null })) };
          if (command === "read_text") return { text: files[args.name], encoding: "utf8" };
          if (command === "file_icons") return args.items.map(() => null);
          return null;
        },
      };
    }, source);
    await page.goto("http://dirlume.test/");
    const left = page.locator("#left-files");
    const select = (name) => left.locator(`[data-tooltip=${JSON.stringify(name)}]`).click();
    const open = async (name, key) => {
      await select(name);
      await left.press(key);
      return page.getByRole("region", { name, exact: true });
    };
    const close = (editor) => editor.getByRole("button", { name: "Close document", exact: true }).click();
    const role = (scope, name, text) => scope.locator(`.identifier-${name}`).filter({ hasText: new RegExp(`^${text}$`) });
    const expected = {
      class: "Worker", interface: "IWork", struct: "Point", enum: "Mode", record: "Row", delegate: "Make",
      "type-parameter": "TValue", "enum-member": "Ready", function: "Run", property: "Property",
      field: "field", parameter: "value", local: "local", constant: "Limit",
    };
    let window = await open("symbols.cs", "F4");
    for (const [kind, text] of Object.entries(expected)) await role(window, kind, text).first().waitFor();
    for (const kind of ["interface", "struct", "enum", "type-parameter", "enum-member", "function", "field", "parameter"]) {
      assert.ok(await role(window, kind, expected[kind]).count() > 1, `Expected matching ${kind} declarations and references.`);
    }
    assert.equal(await role(window, "class", "Worker").evaluate((node) => getComputedStyle(node).color), "rgb(116, 44, 77)");
    assert.equal(await role(window, "interface", "IWork").first().evaluate((node) => getComputedStyle(node).color), "rgb(49, 104, 60)");
    await window.getByRole("button", { name: "Syntax", exact: true }).click();
    await page.getByRole("option", { name: "Plain text", exact: true }).click();
    await role(window, "class", "Worker").waitFor({ state: "hidden" });
    await close(window);
    window = await open("symbols.cs", "F3");
    assert.equal(await role(window, "class", "Worker").evaluate((node) => getComputedStyle(node).color), "rgb(41, 78, 118)");
    await close(window);
    await select("symbols.cs");
    await left.press("Control+q");
    await role(page.locator(".quick-view-source"), "class", "Worker").waitFor();
    await left.press("Control+q");
    window = await open("symbols.md", "F3");
    await role(window, "enum-member", "Ready").first().waitFor();
    await close(window);

    const assets = await readdir("dist/assets");
    const workerPath = (name) => "/assets/" + assets.find((file) => file.startsWith(`${name}.worker-`) && file.endsWith(".js"));
    const workerRequest = (url, request) => page.evaluate(({ url, request }) => new Promise((resolve, reject) => {
      const worker = new Worker(url, { type: "module" });
      worker.onmessage = ({ data }) => { worker.terminate(); resolve(data); };
      worker.onerror = (error) => { worker.terminate(); reject(new Error(error.message)); };
      worker.postMessage(request);
    }), { url, request });
    for (const [language, source, style, text] of [
      ["TypeScript", "interface I {} class Box<T> { read(x:T): T { return x; } }", "identifier-type-parameter", "T"],
      ["Python", "def read(value):\n    result = value\n    return result\n", "identifier-parameter", "value"],
      ["Rust", "enum Mode { Ready } fn run() { let current = Mode::Ready; }", "identifier-enum-member", "Ready"],
      ["Shell", "worker() { local temp=1; echo $temp; }\nworker", "identifier-function", "worker"],
    ]) {
      const { spans } = await workerRequest(workerPath("identifierSyntax"), { id: 1, language, source });
      assert.ok(spans.filter((span) => span.style === style && source.slice(span.from, span.to) === text).length >= 2, language);
    }
    const file = { name: "symbols.cs", place: { kind: "local", path: "/fixture" } };
    const comparison = await workerRequest(workerPath("compare"), {
      left: source, right: source.replaceAll("Ready", "Waiting"), whitespace: true, files: { left: file, right: file },
    });
    const fragments = (side) => comparison.blocks.flatMap(({ rows }) => rows.flatMap((row) => row[side]?.fragments ?? []));
    for (const [side, name] of [["left", "Ready"], ["right", "Waiting"]]) {
      const colored = fragments(side).filter(({ syntax }) => syntax?.includes("identifier-enum-member"));
      assert.ok(colored.some(({ text }) => text === name) || colored.map(({ text }) => text).join("").includes(name), side);
    }
    console.log("Verified identifier roles and scheme overrides in the Editor, Viewer, Quick View, Markdown, and comparison worker.");
  } finally { await page.close(); }
}

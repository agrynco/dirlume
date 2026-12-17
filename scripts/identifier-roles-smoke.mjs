import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { resolve } from "node:path";

const source = `// A comment with a unicode character: é
interface IWork {}
interface IService {}
class Service : IService {}
class DocumentUploadOptions {}
class Installation {
  void Configure<T>(int a, int b) {
    AddScoped<IService, Service>();
    Dictionary<Service, List<IService>> map;
    AddOptions<DocumentUploadOptions>();
    var key = DocumentUploadOptions.SectionName;
    Register<Installation, IUnknown, T, Point>();
    if (a < b) return;
  }
}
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
  const page = await browser.newPage({ viewport: { width: 1050, height: 1300 }, colorScheme: "light" });
  page.setDefaultTimeout(10000);
  try {
    await page.route("http://dirlume.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
    });
    await page.addInitScript((source) => {
      const files = { "symbols.cs": source, "symbols.md": "```csharp\n" + source + "\n```\n",
        "before.sh": 'echo "$HOME"\necho "old"\n', "after.sh": 'echo "$HOME"\necho "new"\n',
      };
      const path = /Windows/.test(navigator.userAgent) ? "C:\\fixture" : "/fixture";
      if (!localStorage.getItem("dirlume.preferences.v1")) localStorage.setItem("dirlume.preferences.v1", JSON.stringify({ theme: "system", systemLightScheme: "custom:roles", showTitlebarScheme: true, schemes: [{
        id: "roles", name: "Role colors", base: "light", fonts: {},
        argumentStyles: { "identifier-generic-class": { bold: true }, "identifier-generic-interface": { italic: true } },
        colors: {
          "identifier-generic-class": "#123456", "identifier-generic-interface": "#654321",
          "identifier-class": "#294e76", "editor-identifier-class": "#742c4d", "identifier-interface": "#31683c",
          "syntax-property": "#1e4a7b",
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
    async function verifyArguments(scope) {
      const classes = role(scope, "generic-class", "Service");
      const interfaces = role(scope, "generic-interface", "IService");
      await interfaces.first().waitFor();
      assert.equal(await classes.count(), 2);
      assert.equal(await interfaces.count(), 2);
      assert.equal(await role(scope, "generic-class", "DocumentUploadOptions").count(), 1);
      assert.equal(await role(scope, "class", "DocumentUploadOptions").count(), 2);
      assert.equal(await role(scope, "generic-class", "Installation").count(), 1);
      assert.equal(await scope.locator(".identifier-generic-interface, .identifier-generic-class").count(), 6);
      const visual = locator => locator.first().evaluate(node => {
        const { color, fontWeight, fontStyle } = getComputedStyle(node);
        return [color, fontWeight, fontStyle];
      });
      assert.deepEqual(await visual(classes), ["rgb(18, 52, 86)", "700", "normal"]);
      assert.deepEqual(await visual(interfaces), ["rgb(101, 67, 33)", "400", "italic"]);
    }
    let window = await open("symbols.cs", "F4");
    await verifyArguments(window);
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
    await verifyArguments(window);
    assert.equal(await role(window, "class", "Worker").evaluate((node) => getComputedStyle(node).color), "rgb(41, 78, 118)");
    await close(window);
    await select("symbols.cs");
    await left.press("Control+q");
    await role(page.locator(".quick-view-source"), "class", "Worker").waitFor();
    await left.press("Control+q");
    window = await open("symbols.md", "F3");
    await role(window, "enum-member", "Ready").first().waitFor();
    await close(window);

    const color = (token) => token.evaluate((node) => getComputedStyle(node).color);
    const shellVariable = (scope) => scope.locator(".syntax-property").filter({ hasText: /^(?:\$)?HOME$/ }).first();
    const right = page.locator("#right-files");
    const scheme = page.getByRole("combobox", { name: "Color scheme", exact: true });
    const schemeColors = new Set();
    for (const appearance of ["custom:roles", "light", "dark"]) {
      await scheme.selectOption(appearance);
      window = await open("before.sh", "F3");
      const viewerColor = await color(shellVariable(window));
      schemeColors.add(viewerColor);
      if (appearance === "custom:roles") assert.equal(viewerColor, "rgb(30, 74, 123)");
      await close(window);
      window = await open("before.sh", "F4");
      assert.equal(await color(shellVariable(window)), viewerColor);
      await close(window);
      await select("before.sh");
      await left.press("Control+q");
      assert.equal(await color(shellVariable(page.locator(".quick-view-source"))), viewerColor);
      await left.press("Control+q");
      await right.locator('[data-tooltip="after.sh"]').click();
      await right.press("Shift+F11");
      const comparison = page.getByRole("dialog", { name: "Compare files", exact: true });
      assert.equal(await color(shellVariable(comparison)), viewerColor);
      await comparison.getByRole("button", { name: "Options", exact: true }).click();
      const layout = comparison.getByRole("combobox", { name: "Layout", exact: true });
      for (const mode of ["unified", "side-by-side"]) {
        await layout.selectOption(mode);
        const difference = comparison.getByLabel("File differences", { exact: true });
        await difference.locator(".diff-text mark").first().waitFor();
        assert.equal(await color(shellVariable(comparison)), viewerColor);
        assert.equal(await difference.getAttribute("data-layout"), mode);
      }
      await comparison.getByRole("button", { name: "Options", exact: true }).press("Escape");
      await comparison.press("Escape");
      await comparison.waitFor({ state: "hidden" });
    }
    assert.equal(schemeColors.size, 3);
    await scheme.selectOption("custom:roles");
    await page.getByRole("button", { name: "Options", exact: true }).click();
    const options = page.getByRole("dialog", { name: "Options", exact: true });
    const search = options.getByRole("searchbox", { name: "Search settings" });
    await search.fill("Generic class arguments");
    await options.getByRole("button", { name: "Text tools", exact: true }).click();
    await options.getByRole("checkbox", { name: "Generic class arguments Italic", exact: true }).check();
    await options.getByLabel("Generic interface arguments hex", { exact: true }).fill("#663399");
    await options.getByRole("button", { name: "Done", exact: true }).click();
    await options.waitFor({ state: "hidden" });
    await page.reload();
    window = await open("symbols.cs", "F3");
    assert.equal(await role(window, "generic-class", "Service").first().evaluate(node => getComputedStyle(node).fontStyle), "italic");
    assert.equal(await color(role(window, "generic-interface", "IService").first()), "rgb(102, 51, 153)");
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
      for (const kind of ["generic-class", "generic-interface"]) {
        assert.ok(fragments(side).some(fragment => fragment.syntax?.includes("identifier-" + kind)), side + kind);
      }
      const colored = fragments(side).filter(({ syntax }) => syntax?.includes("identifier-enum-member"));
      assert.ok(colored.some(({ text }) => text === name) || colored.map(({ text }) => text).join("").includes(name), side);
    }
    const multiline = '/* Header\n * old text\n */\nconst note = `first\nold text\nlast`;';
    const changed = await workerRequest(workerPath("compare"), {
      left: multiline, right: multiline.replaceAll("old", "new"), whitespace: true,
      files: { left: { ...file, name: "old.ts" }, right: { ...file, name: "new.ts" } },
    });
    for (const [number, syntax] of [[2, "syntax-comment"], [5, "syntax-string"]]) {
      const row = changed.blocks.flatMap(({ rows }) => rows).find(({ right }) => right?.number === number);
      assert.ok(row.right.fragments.some((fragment) => fragment.changed && fragment.syntax?.includes(syntax)), syntax);
      assert.ok(row.left.fragments.some((fragment) => fragment.changed && fragment.syntax?.includes(syntax)), syntax);
    }
    const unknown = await workerRequest(workerPath("compare"), {
      left: multiline, right: multiline.replaceAll("old", "new"), whitespace: true,
      files: { left: { ...file, name: "old.unknown" }, right: { ...file, name: "new.unknown" } },
    });
    assert.ok(unknown.blocks.every(({ rows }) => rows.every(({ left, right }) =>
      [left, right].every((line) => !line?.fragments?.some(({ syntax }) => syntax)))));
    console.log("Verified shared source colors and scheme overrides across document and comparison views, including shell fallbacks and multiline edits.");
  } finally { await page.close(); }
}

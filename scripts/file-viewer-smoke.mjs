import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { strToU8, zipSync } from "fflate";
import iconv from "iconv-lite";
import { editPaneAddress } from "./pane-address-smoke.mjs";

const searchFile = "nginx-search.conf";
const searchText = "proxy_pass http://$backend;\nproxy_redirect http://$BACKEND;\nproxy_pass http://${backend};\n";

export function workbookFixture() {
  const relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const packageRelationships = "http://schemas.openxmlformats.org/package/2006/relationships";
  const spreadsheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const sheet = (value) => `<worksheet xmlns="${spreadsheet}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${value}</t></is></c><c r="B1"><v>42</v></c></row></sheetData></worksheet>`;
  const files = {
    "_rels/.rels": `<Relationships xmlns="${packageRelationships}"><Relationship Id="rId1" Type="${relationships}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${spreadsheet}" xmlns:r="${relationships}"><sheets><sheet name="Summary" sheetId="1" r:id="rId1"/><sheet name="Details" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${packageRelationships}"><Relationship Id="rId1" Type="${relationships}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${relationships}/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": sheet("First sheet"),
    "xl/worksheets/sheet2.xml": sheet("Second sheet"),
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, xml]) => [name, strToU8(xml)])), { level: 0 });
}

export function binaryFixture() {
  const bytes = Buffer.alloc(8192);
  bytes.write("First bytes", 0);
  bytes.write("Later bytes", 4096);
  return bytes;
}

export async function openViewer(page, side, name) {
  const list = page.locator(`#${side}-files`);
  await list.locator(`[data-tooltip=${JSON.stringify(name)}]`).click();
  await list.press("F3");
  const view = page.locator(`.text-window:not([hidden])[aria-label=${JSON.stringify(name)}]`);
  await view.waitFor();
  return view;
}

export async function verifyWorkbook(page, side, name) {
  const view = await openViewer(page, side, name);
  await view.getByRole("cell", { name: "First sheet", exact: true }).waitFor();
  await view.getByRole("cell", { name: "42", exact: true }).waitFor();
  await view.getByRole("combobox", { name: "Worksheet" }).selectOption({ label: "Details" });
  await view.getByRole("cell", { name: "Second sheet", exact: true }).waitFor();
  await view.getByRole("button", { name: "Hex", exact: true }).click();
  const hex = view.getByLabel("Hexadecimal contents");
  await hex.locator('[data-byte-offset="0"]').filter({ hasText: "50 4B 03 04" }).waitFor();
  await view.getByRole("button", { name: "Close document", exact: true }).click();
}

export async function verifyBinary(page, side, name) {
  const view = await openViewer(page, side, name);
  const raw = view.getByLabel("Binary contents", { exact: true });
  await raw.locator('[data-byte-offset="0"]').filter({ hasText: "First bytes" }).waitFor();
  const toggle = view.getByRole("button", { name: "Hex", exact: true });
  assert.equal(await toggle.getAttribute("aria-pressed"), "false");
  await toggle.click();
  const hex = view.getByLabel("Hexadecimal contents");
  await hex.locator('[data-byte-offset="0"]').filter({ hasText: "First bytes" }).waitFor();
  assert.equal(await encodingIndicator(view).count(), 0);
  await openEncoding(view);
  await page.getByRole("dialog", { name: "Encoding", exact: true }).getByRole("button", { name: "Cancel", exact: true }).click();
  await hex.waitFor();
  await view.getByRole("textbox", { name: "Byte offset" }).fill("0x1000");
  await view.getByRole("button", { name: "Go to offset", exact: true }).click();
  await hex.locator('[data-byte-offset="4096"]').filter({ hasText: "Later bytes" }).waitFor();
  await toggle.click();
  await raw.locator('[data-byte-offset="0"]').filter({ hasText: "First bytes" }).waitFor();
  await view.getByRole("button", { name: "Close document", exact: true }).click();
}

const encodingIndicator = (view) => view.getByRole("button", { name: /^Encoding · / });

async function openEncoding(view) {
  const indicator = encodingIndicator(view);
  if (await indicator.isVisible()) {
    await indicator.click();
  } else {
    const bar = view.getByRole("menubar", { name: "Document menu", exact: true });
    await bar.getByRole("menuitem", { name: "Navigate", exact: true }).click();
    await bar.getByRole("menu", { name: "Navigate", exact: true }).getByRole("menuitem", { name: "Encoding", exact: true }).click();
  }
}

async function verifyEncodingDialog(page, view) {
  const dialog = page.getByRole("dialog", { name: "Encoding", exact: true });
  const input = dialog.getByRole("combobox", { name: "Text encoding" });
  const choices = dialog.getByRole("listbox", { name: "Encoding" });
  const option = (name, selected) => choices.getByRole("option", { name, exact: true, selected });
  const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
  const apply = dialog.getByRole("button", { name: "Apply", exact: true });
  const decoded = view.getByText("Привет", { exact: true }).filter({ visible: true }).first();

  await openEncoding(view);
  await option("Automatic", true).waitFor();
  const actual = await dialog.evaluate((element) => {
    const list = element.querySelector('[role="listbox"]');
    const footer = element.querySelector(".dialog-footer");
    list.scrollTop = list.scrollHeight;
    return list.scrollTop > 0 && list.getBoundingClientRect().bottom <= footer.getBoundingClientRect().top &&
      footer.getBoundingClientRect().bottom <= innerHeight;
  });
  assert.ok(actual, "The list scrolls without covering the footer.");
  await input.fill("866");
  assert.deepEqual(await choices.getByRole("option").allTextContents(), ["CP866"]);
  await input.press("ArrowDown");
  await input.press("Enter");
  await option("CP866", true).waitFor();
  await apply.click();
  await decoded.waitFor();
  await view.getByRole("button", { name: "Encoding · CP866", exact: true }).waitFor();

  assert.equal(await encodingIndicator(view).textContent(), "CP866");
  assert.equal(await encodingIndicator(view).getAttribute("data-tooltip"), "Encoding · CP866");
  await encodingIndicator(view).press("Enter");
  await option("CP866", true).waitFor();
  assert.equal(await input.inputValue(), "CP866");
  await input.fill("unknown-encoding-999");
  await apply.click();
  await dialog.getByRole("alert").getByText("Unknown text encoding.", { exact: true }).waitFor();
  await cancel.click();
  await openEncoding(view);
  await option("CP866", true).waitFor();
  await option("Automatic").click();
  await option("Automatic", true).waitFor();
  await input.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await view.getByRole("button", { name: "Encoding · CP866", exact: true }).waitFor();

  await openEncoding(view);
  await input.fill("ibm866");
  await apply.click();
  await view.getByRole("button", { name: "Encoding · ibm866", exact: true }).waitFor();
  await decoded.waitFor();
  await openEncoding(view);
  await option("ibm866", true).waitFor();
  await option("Automatic").click();
  await apply.click();
  await dialog.waitFor({ state: "hidden" });
  await openEncoding(view);
  await option("Automatic", true).waitFor();
  await cancel.click();
}

async function verifyLiveSearch(page) {
  const viewer = await openViewer(page, "left", searchFile);
  const mac = await page.evaluate(() => navigator.userAgent.includes("Macintosh"));
  await viewer.locator(".cm-scroller").press(mac ? "Meta+f" : "Control+f");
  const search = viewer.getByRole("searchbox", { name: "Search text", exact: true });
  const highlights = viewer.locator(".source-search-match");
  await search.fill("$backend");
  await highlights.nth(1).waitFor();
  assert.deepEqual(await highlights.allTextContents(), ["$backend", "$BACKEND"]);
  assert.notEqual(await highlights.first().evaluate((match) => getComputedStyle(match).backgroundColor), "rgba(0, 0, 0, 0)");
  const selectedMatch = async (index) => {
    await page.waitForFunction((index) => {
      const editor = document.querySelector(".text-window:not([hidden]) .cm-editor");
      const highlight = editor?.querySelectorAll(".source-search-match")[index]?.getBoundingClientRect();
      return highlight && [...editor.querySelectorAll(".cm-selectionBackground")].some((selection) => {
        const rect = selection.getBoundingClientRect();
        return rect.left < highlight.right && rect.right > highlight.left && rect.top < highlight.bottom && rect.bottom > highlight.top;
      });
    }, index);
  };
  for (const index of [0, 1, 0]) {
    await viewer.getByRole("button", { name: "Find next", exact: true }).click();
    await selectedMatch(index);
  }
  await search.fill("${backend}");
  await highlights.filter({ hasText: "${backend}" }).waitFor();
  assert.deepEqual(await highlights.allTextContents(), ["${backend}"]);
  await search.fill("");
  await highlights.first().waitFor({ state: "detached" });
  await search.fill("$backend");
  await highlights.nth(1).waitFor();
  await viewer.getByRole("button", { name: "Close search", exact: true }).click();
  await highlights.first().waitFor({ state: "detached" });
  await viewer.getByRole("button", { name: "Close document", exact: true }).click();
}

export async function testNativeFileViewer(page, root) {
  const directory = join(root, "file-viewer");
  await mkdir(directory);
  await writeFile(join(directory, "Workbook.xlsx"), workbookFixture());
  await writeFile(join(directory, "Unknown"), binaryFixture());
  await writeFile(join(directory, "Broken.xlsx"), binaryFixture());
  await writeFile(join(directory, searchFile), searchText);
  const odt = zipSync({ mimetype: strToU8("application/vnd.oasis.opendocument.text"),
    "content.xml": strToU8('<?xml version="1.0"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"/>') },
  { level: 0 });
  await writeFile(join(directory, "Document.odt"), odt);
  const encodings = [
    ["UTF-8", "Héllo"], ["UTF-16LE", "Héllo"], ["UTF-16BE", "Héllo"],
    ["UTF-32LE", "Héllo"], ["UTF-32BE", "Héllo"],
    ["Windows-1251", "Привіт"], ["CP866", "Привет"], ["ISO-8859-2", "żółć"], ["KOI8-R", "Привет"],
    ["MacRoman", "Héllo"], ["Shift_JIS", "日本語"], ["GB18030", "测试𠀀"], ["Big5", "繁體"], ["EUC-KR", "안녕하세요"],
  ];
  for (const [encoding, value] of encodings) await writeFile(join(directory, `${encoding}.txt`), iconv.encode(value, encoding));
  const address = await editPaneAddress(page, "left");
  const previous = await address.inputValue();
  await address.fill(directory);
  await address.press("Enter");
  await verifyLiveSearch(page);
  await verifyWorkbook(page, "left", "Workbook.xlsx");
  await verifyBinary(page, "left", "Unknown");
  await verifyBinary(page, "left", "Broken.xlsx");
  const odtView = await openViewer(page, "left", "Document.odt");
  const odtRaw = odtView.getByLabel("Binary contents", { exact: true });
  await odtRaw.locator('[data-byte-offset="0"]').filter({ hasText: "PK♥♦" }).waitFor();
  await odtView.getByRole("button", { name: "Close document", exact: true }).click();
  for (const [encoding, value] of encodings) {
    const view = await openViewer(page, "left", `${encoding}.txt`);
    if (encoding === "CP866") await verifyEncodingDialog(page, view);
    await openEncoding(view);
    const dialog = page.getByRole("dialog", { name: "Encoding", exact: true });
    await dialog.getByLabel("Text encoding", { exact: true }).fill(encoding);
    await dialog.getByRole("button", { name: "Apply", exact: true }).click();
    await view.locator(".cm-content").getByText(value, { exact: true }).waitFor();
    const indicator = view.getByRole("button", { name: `Encoding · ${encoding}`, exact: true });
    await indicator.waitFor();
    assert.equal(await indicator.textContent(), encoding);
    await view.getByRole("button", { name: "Hex", exact: true }).click();
    await view.getByLabel("Hexadecimal contents").waitFor();
    await view.getByRole("button", { name: "Close document", exact: true }).click();
    assert.deepEqual(await readFile(join(directory, `${encoding}.txt`)), iconv.encode(value, encoding));
  }
  const back = await editPaneAddress(page, "left");
  await back.fill(previous);
  await back.press("Enter");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({ viewport: { width: 540, height: 380 }, locale: "en-US" });
    page.setDefaultTimeout(8000);
    await page.route("http://dirlume.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({ path: join("dist", path === "/" ? "index.html" : path) });
    });
    await page.addInitScript(({ bytes, searchFile, searchText }) => {
      const name = "notes.md";
      const path = /Windows/.test(navigator.userAgent) ? "C:\\fixture" : "/fixture";
      window.__TAURI_INTERNALS__ = {
        transformCallback: () => 1,
        invoke: async (command, args) => {
          if (command === "locations") return [{ label: "Home", path }];
          if (command === "list_directory") return { path, parent: null, omitted: 0,
            entries: [{ name, size: bytes.length }, { name: searchFile, size: searchText.length }].map((entry) =>
              ({ ...entry, directory: false, hidden: false, link: false, modified: null })) };
          if (command === "file_icons") return args.items.map(() => null);
          if (command === "read_bytes") return { data: bytes.slice(args.offset), length: bytes.length };
          if (command === "read_preview_image") return new Uint8Array(bytes).buffer;
          if (command === "read_text") {
            if (args.name === searchFile) return { text: searchText, encoding: "utf8" };
            throw new Error("The file contains binary data.");
          }
          return null;
        },
      };
    }, { bytes: [...iconv.encode("Привет", "CP866")], searchFile, searchText });
    await page.goto("http://dirlume.test/");
    const encoding = await openViewer(page, "left", "notes.md");
    await verifyEncodingDialog(page, encoding);
    await encoding.getByRole("button", { name: "Close document", exact: true }).click();
    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      await verifyLiveSearch(page);
    }
    console.log("Verified live literal highlights, current result, wraparound, and clearing Viewer search in both themes.");
    console.log("Verified keyboard and pointer encoding choices, aliases, invalid input, and a fixed footer in a narrow Viewer.");
  } finally {
    await browser.close();
  }
}

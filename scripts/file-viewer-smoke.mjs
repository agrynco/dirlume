import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import iconv from "iconv-lite";
import { editPaneAddress } from "./pane-address-smoke.mjs";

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
  await view.getByRole("textbox", { name: "Byte offset" }).fill("0x1000");
  await view.getByRole("button", { name: "Go to offset", exact: true }).click();
  await hex.locator('[data-byte-offset="4096"]').filter({ hasText: "Later bytes" }).waitFor();
  await toggle.click();
  await raw.locator('[data-byte-offset="0"]').filter({ hasText: "First bytes" }).waitFor();
  await view.getByRole("button", { name: "Close document", exact: true }).click();
}

export async function testNativeFileViewer(page, root) {
  const directory = join(root, "file-viewer");
  await mkdir(directory);
  await writeFile(join(directory, "Workbook.xlsx"), workbookFixture());
  await writeFile(join(directory, "Unknown"), binaryFixture());
  await writeFile(join(directory, "Broken.xlsx"), binaryFixture());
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
  await verifyWorkbook(page, "left", "Workbook.xlsx");
  await verifyBinary(page, "left", "Unknown");
  await verifyBinary(page, "left", "Broken.xlsx");
  const odtView = await openViewer(page, "left", "Document.odt");
  const odtRaw = odtView.getByLabel("Binary contents", { exact: true });
  await odtRaw.locator('[data-byte-offset="0"]').filter({ hasText: "PK♥♦" }).waitFor();
  await odtView.getByRole("button", { name: "Close document", exact: true }).click();
  for (const [encoding, value] of encodings) {
    const view = await openViewer(page, "left", `${encoding}.txt`);
    await view.getByRole("button", { name: "Encoding", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Encoding", exact: true });
    await dialog.getByLabel("Text encoding", { exact: true }).fill(encoding);
    await dialog.getByRole("button", { name: "Apply", exact: true }).click();
    await view.locator(".cm-content").getByText(value, { exact: true }).waitFor();
    await view.getByRole("button", { name: "Hex", exact: true }).click();
    await view.getByLabel("Hexadecimal contents").waitFor();
    await view.getByRole("button", { name: "Close document", exact: true }).click();
    assert.deepEqual(await readFile(join(directory, `${encoding}.txt`)), iconv.encode(value, encoding));
  }
  const back = await editPaneAddress(page, "left");
  await back.fill(previous);
  await back.press("Enter");
}

import { strFromU8, unzipSync, zipSync } from "fflate";
import readWorkbook from "read-excel-file/browser";
import { SaxesParser } from "saxes";

const maximumExpandedBytes = 48 * 1024 * 1024;
const maximumCells = 500_000;

self.onmessage = async ({ data }: MessageEvent<ArrayBuffer>) => {
  try {
    let expandedSize = 0;
    const entries = unzipSync(new Uint8Array(data), { filter: ({ originalSize }) => {
      expandedSize += originalSize;
      if (expandedSize > maximumExpandedBytes) throw new Error("Workbook is too large to preview.");
      return true;
    } });
    // XLSX can put a single value at a very distant address. Bound the dense grid
    // before the reader allocates rows and pads them to the sheet's width.
    let cells = 0;
    for (const [name, entry] of Object.entries(entries)) {
      if (!name.endsWith(".xml")) continue;
      const xml = new SaxesParser({ xmlns: true });
      let inSheet = false;
      let rows = 0;
      let columns = 0;
      let currentColumn = 0;
      xml.on("doctype", () => { throw new Error("Invalid XLSX XML."); });
      xml.on("opentag", ({ local, attributes }) => {
        if (local === "sheetData") inSheet = true;
        if (local === "row" && inSheet) {
          rows = Math.max(rows + 1, Number(attributes.r?.value ?? 0));
          currentColumn = 0;
        }
        if (local === "c" && inSheet) {
          const address = /^([A-Z]{1,3})([1-9]\d*)$/.exec(attributes.r?.value ?? "");
          if (attributes.r && !address) throw new Error("Invalid worksheet cell address.");
          currentColumn = address ? [...address[1]].reduce((index, letter) => index * 26 + letter.charCodeAt(0) - 64, 0) : currentColumn + 1;
          columns = Math.max(columns, currentColumn);
          rows = Math.max(rows, Number(address?.[2] ?? 1));
        }
        if (inSheet && (!Number.isSafeInteger(rows) || cells + rows * Math.max(columns, 1) > maximumCells)) {
          throw new Error("Workbook is too large to preview.");
        }
      });
      xml.on("closetag", ({ local }) => { if (local === "sheetData") inSheet = false; });
      xml.write(strFromU8(entry)).close();
      cells += rows * columns;
    }
    // Store the validated entries uncompressed so the reader can use this worker
    // without spawning a nested blob worker inside the webview.
    self.postMessage(await readWorkbook(zipSync(entries, { level: 0 }), { trim: false }));
  } catch {
    self.postMessage(null);
  }
};

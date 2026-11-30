import { Buffer } from "buffer";
import { analyse } from "chardet";
import { decode, encodingExists as iconvSupports } from "iconv-lite";

const controls = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f]/u;

function browserDecoder(name: string) {
  try { return new TextDecoder(name, { fatal: true }); } catch { return undefined; }
}

export function encodingExists(name: string) {
  return iconvSupports(name) || Boolean(browserDecoder(name));
}

export function looksLikeText(text: string) {
  return !controls.test(text);
}

export function decodeViewerText(source: ArrayBuffer, selected: string) {
  const bytes = Buffer.from(source);
  if (selected) {
    const text = iconvSupports(selected) ? decode(bytes, selected) : browserDecoder(selected)?.decode(bytes);
    return text === undefined ? null : { text, encoding: selected };
  }

  const bom = bytes.toString("hex", 0, 4);
  const unicode = bom.startsWith("fffe0000") ? "UTF-32LE" : bom.startsWith("0000feff") ? "UTF-32BE" :
    bom.startsWith("fffe") ? "UTF-16LE" : bom.startsWith("feff") ? "UTF-16BE" : undefined;
  // A BOM is conclusive. Without one, avoid interpreting binary data as a legacy code page.
  if (!unicode && bytes.subarray(0, 8192).some((byte) => byte < 9 || (byte > 13 && byte < 32))) return null;
  const detected = unicode ?? analyse(bytes.subarray(0, 64 * 1024)).find(({ confidence }) => confidence >= 80)?.name;
  if (!detected || !encodingExists(detected)) return null;
  const text = iconvSupports(detected) ? decode(bytes, detected) : browserDecoder(detected)?.decode(bytes);
  if (text === undefined) return null;
  if (text.includes("\ufffd") || !looksLikeText(text)) return null;
  return { text, encoding: detected };
}

// Plain text from a PDF, for the rule-based extractors. The documents module reads Word, HTML
// and text files but not PDFs, so this fills that gap for acquisition only.
//
// It handles what bank and brokerage statement generators usually write: uncompressed or
// FlateDecode content streams, text drawn with Tj / TJ / ' / " in standard-encoded fonts, and
// line breaks from Td / TD / T* / Tm. It does NOT handle scanned images (no OCR), encrypted
// PDFs, or fonts with custom CID encodings without a ToUnicode map; those come back empty or
// garbled, and the screen says the file could not be read.

import { inflateSync } from "node:zlib";

const MAX_STREAMS = 2000;

/** The decoded content of every stream in the file that decodes as text-drawing operators. */
function streams(pdf: Buffer): string[] {
  const out: string[] = [];
  const s = pdf.toString("latin1");
  let at = 0;
  for (let n = 0; n < MAX_STREAMS; n++) {
    const k = s.indexOf("stream", at);
    if (k < 0) break;
    if (s.slice(k - 3, k) === "end") {
      at = k + 6;
      continue;
    }
    let start = k + 6;
    if (s[start] === "\r") start++;
    if (s[start] === "\n") start++;
    const end = s.indexOf("endstream", start);
    if (end < 0) break;
    const dictStart = s.lastIndexOf("<<", k);
    const dict = dictStart >= 0 ? s.slice(dictStart, k) : "";
    let body = pdf.subarray(start, end);
    at = end + 9;
    if (/\/(Image|XObject\s*\/Subtype\s*\/Image)|\/DCTDecode|\/JPXDecode/.test(dict)) continue;
    if (/\/FlateDecode/.test(dict)) {
      try {
        body = inflateSync(body);
      } catch {
        try {
          body = inflateSync(body.subarray(0, body.length - 1));
        } catch {
          continue;
        }
      }
    } else if (/\/Filter/.test(dict)) continue; // other filters (LZW, ASCII85...) not supported
    const text = body.toString("latin1");
    if (/\b(Tj|TJ)\b|'\s*$/m.test(text) && /\bBT\b/.test(text)) out.push(text);
  }
  return out;
}

function literal(src: string, i: number): [string, number] {
  // src[i] === "("
  let depth = 1;
  let out = "";
  i++;
  while (i < src.length && depth > 0) {
    const c = src[i];
    if (c === "\\") {
      const nx = src[i + 1];
      const map: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", "(": "(", ")": ")", "\\": "\\" };
      if (nx in map) (out += map[nx]), (i += 2);
      else if (/[0-7]/.test(nx)) {
        const m = /^[0-7]{1,3}/.exec(src.slice(i + 1))![0];
        out += String.fromCharCode(parseInt(m, 8));
        i += 1 + m.length;
      } else if (nx === "\r" || nx === "\n") i += nx === "\r" && src[i + 2] === "\n" ? 3 : 2;
      else (out += nx ?? ""), (i += 2);
      continue;
    }
    if (c === "(") depth++;
    if (c === ")") {
      depth--;
      if (depth === 0) break;
    }
    out += c;
    i++;
  }
  return [out, i + 1];
}

function hexString(src: string, i: number): [string, number] {
  const end = src.indexOf(">", i);
  let hex = src.slice(i + 1, end).replace(/\s+/g, "");
  if (hex.length % 2) hex += "0";
  let out = "";
  // Two-byte (CID) strings with a leading zero byte are common for simple Unicode fonts.
  const twoByte = hex.length >= 4 && hex.length % 4 === 0 && /^(00[0-9a-f]{2})+$/i.test(hex);
  for (let k = 0; k < hex.length; k += twoByte ? 4 : 2) out += String.fromCharCode(parseInt(hex.slice(k, k + (twoByte ? 4 : 2)), 16));
  return [out, end + 1];
}

/** Turn one content stream into lines of text. */
function contentText(src: string): string {
  let out = "";
  const stack: any[] = [];
  let i = 0;
  let lastY: number | null = null;
  const nl = () => {
    if (out && !out.endsWith("\n")) out += "\n";
  };
  while (i < src.length) {
    const c = src[i];
    if (c === "(") {
      const [s, j] = literal(src, i);
      stack.push(s);
      i = j;
      continue;
    }
    if (c === "<" && src[i + 1] !== "<") {
      const [s, j] = hexString(src, i);
      stack.push(s);
      i = j;
      continue;
    }
    if (c === "[") {
      stack.push("[");
      i++;
      continue;
    }
    if (c === "]") {
      const arr: any[] = [];
      while (stack.length && stack[stack.length - 1] !== "[") arr.unshift(stack.pop());
      stack.pop();
      stack.push(arr);
      i++;
      continue;
    }
    if (c === "%") {
      while (i < src.length && src[i] !== "\n" && src[i] !== "\r") i++;
      continue;
    }
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const m = /^[^\s()<>\[\]{}\/%]+|^\/[^\s()<>\[\]{}\/%]*|^<<|^>>|^[{}]/.exec(src.slice(i, i + 64));
    if (!m) {
      i++;
      continue;
    }
    const tok = m[0];
    i += tok.length;
    if (/^[-+]?(\d+\.?\d*|\.\d+)$/.test(tok)) {
      stack.push(Number(tok));
      continue;
    }
    if (tok.startsWith("/")) {
      stack.push(tok);
      continue;
    }
    switch (tok) {
      case "Tj":
        out += String(stack.pop() ?? "");
        break;
      case "'":
      case '"':
        nl();
        out += String(stack.pop() ?? "");
        break;
      case "TJ": {
        const arr = stack.pop();
        if (Array.isArray(arr))
          for (const part of arr) {
            if (typeof part === "string") out += part;
            else if (typeof part === "number" && part < -200 && !out.endsWith(" ")) out += " ";
          }
        break;
      }
      case "Td":
      case "TD": {
        const ty = Number(stack[stack.length - 1]);
        const tx = Number(stack[stack.length - 2]);
        if (ty) nl();
        else if (tx > 0 && out && !/[\s]$/.test(out)) out += " ";
        break;
      }
      case "Tm": {
        const y = Number(stack[stack.length - 1]);
        if (lastY !== null && Math.abs(y - lastY) > 0.5) nl();
        else if (lastY !== null && out && !/\s$/.test(out)) out += " ";
        lastY = y;
        break;
      }
      case "T*":
        nl();
        break;
      case "BT":
        lastY = null;
        break;
      case "ET":
        nl();
        break;
    }
    if (!["[", "Tj", "TJ", "'", '"'].includes(tok)) stack.length = 0;
  }
  return out;
}

/** Text of a PDF, or "" when nothing readable was found. Never throws. */
export function pdfText(pdf: Buffer): string {
  try {
    if (pdf.subarray(0, 5).toString("latin1") !== "%PDF-") return "";
    if (/\/Encrypt\b/.test(pdf.toString("latin1", Math.max(0, pdf.length - 4096)))) return "";
    return streams(pdf)
      .map(contentText)
      .join("\n")
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
      .replace(/[ \t]+/g, " ")
      .replace(/ *\n */g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  } catch {
    return "";
  }
}

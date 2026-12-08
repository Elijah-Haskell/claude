// Finished blocks -> a Word (.docx) file: Letter size, 1-inch margins, Times New Roman 12 pt,
// page numbers in the footer. Placeholders are highlighted yellow; attorney notes and the DRAFT
// header appear only until the attorney approves. Built with the documents module's zip writer.

import { escapeXml, stripXmlInvalid } from "../../documents/text.ts";
import { writeZip } from "../../documents/zip.ts";
import { draftHeaderText, type RenderOpts } from "./html.ts";
import { type Out, placeholderText } from "./engine.ts";

const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

interface RunOpts {
  bold?: boolean;
  size?: number;
  color?: string;
  highlight?: string;
  caps?: boolean;
}
function run(text: string, o: RunOpts = {}): string {
  const rpr = `<w:rPr>${o.bold ? "<w:b/>" : ""}${o.caps ? "<w:caps/>" : ""}${o.color ? `<w:color w:val="${o.color}"/>` : ""}${o.size ? `<w:sz w:val="${o.size * 2}"/>` : ""}${o.highlight ? `<w:highlight w:val="${o.highlight}"/>` : ""}</w:rPr>`;
  return String(text)
    .split("\n")
    .map((part, i) => `${i ? `<w:r>${rpr}<w:br/></w:r>` : ""}<w:r>${rpr}<w:t xml:space="preserve">${escapeXml(stripXmlInvalid(part))}</w:t></w:r>`)
    .join("");
}
interface ParaOpts {
  center?: boolean;
  indent?: number;
  before?: number;
  after?: number;
  keep?: boolean;
  shade?: string;
  exactLine?: number;
}
function para(runs: string, o: ParaOpts = {}): string {
  const ppr = `<w:pPr>${o.keep ? "<w:keepNext/>" : ""}${o.shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${o.shade}"/>` : ""}<w:spacing w:before="${o.before ?? 0}" w:after="${o.after ?? 200}"${o.exactLine ? ` w:line="${o.exactLine}" w:lineRule="exact"` : ""}/>${o.indent ? `<w:ind w:left="${720 * o.indent}"/>` : ""}${o.center ? '<w:jc w:val="center"/>' : '<w:jc w:val="both"/>'}</w:pPr>`;
  return `<w:p>${ppr}${runs}</w:p>`;
}

export function bodyXml(blocks: Out[], o: RenderOpts): string {
  const ps: string[] = [];
  if (!o.approved) ps.push(para(run(draftHeaderText(o), { bold: true, color: "B00000" }), { shade: "FDECEC" }));
  for (const b of blocks) {
    switch (b.t) {
      case "title":
        ps.push(para(run(b.text, { bold: true, size: 14 }), { center: true, after: b.sub ? 80 : 320 }));
        if (b.sub) ps.push(para(run(b.sub), { center: true, after: 320 }));
        break;
      case "h":
        ps.push(para(run(b.text, { bold: true }), { center: true, before: 240, keep: true }));
        break;
      case "p":
        ps.push(para((b.lead ? run(b.lead + " ", { bold: true }) : "") + run(b.text, { bold: b.bold, caps: b.caps }), { center: b.center, indent: b.indent, keep: b.keep }));
        break;
      case "sig":
        ps.push(para(run("______________________________________"), { before: 480, after: 0, keep: true }));
        if (b.name) ps.push(para(run(b.name), { after: 0, keep: true }));
        ps.push(para(run(b.label, { size: 10 }), { after: b.address ? 0 : 200, keep: !!b.address }));
        if (b.address) ps.push(para(run("Address: ______________________________", { size: 10 }), {}));
        break;
      case "initial":
        ps.push(para(run(`______ Include   ______ Exclude   ${b.text}`), { indent: 1, after: 120 }));
        break;
      case "placeholder":
        ps.push(para(run(placeholderText(b), { bold: true, highlight: "yellow" }), { shade: "FFF4B0" }));
        break;
      case "note":
        if (!o.approved) ps.push(para(run(`Attorney note: ${b.text}`, { size: 10, color: "1F3A93" }), { shade: "E8F0FF" }));
        break;
      case "break":
        ps.push(`<w:p><w:r><w:br w:type="page"/></w:r></w:p>`);
        break;
      case "space":
        ps.push(para("", { before: Math.round(b.inches * 1440), after: 0, exactLine: 20 }));
        break;
    }
  }
  return ps.join("");
}

const xml = (s: string) => Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${s}`, "utf8");

export function toDocx(blocks: Out[], o: RenderOpts): Buffer {
  const footer = `<w:ftr xmlns:w="${W_NS}"><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve">Page </w:t></w:r><w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:t>1</w:t></w:r><w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>`;
  return writeZip(
    [
      {
        name: "[Content_Types].xml",
        data: xml(
          `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`,
        ),
      },
      {
        name: "_rels/.rels",
        data: xml(
          `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`,
        ),
      },
      {
        name: "docProps/core.xml",
        data: xml(
          `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${escapeXml(o.title)}</dc:title><dc:description>${escapeXml((o.approved ? "Attorney approved. " : "DRAFT. ") + "Template " + o.version)}</dc:description></cp:coreProperties>`,
        ),
      },
      {
        name: "word/_rels/document.xml.rels",
        data: xml(
          `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/></Relationships>`,
        ),
      },
      {
        name: "word/styles.xml",
        data: xml(
          `<w:styles xmlns:w="${W_NS}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`,
        ),
      },
      { name: "word/footer1.xml", data: xml(footer) },
      {
        name: "word/document.xml",
        data: xml(
          `<w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}"><w:body>${bodyXml(blocks, o)}<w:sectPr><w:footerReference w:type="default" r:id="rId2"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`,
        ),
      },
    ],
    { date: new Date(Date.UTC(2026, 0, 1)) },
  );
}

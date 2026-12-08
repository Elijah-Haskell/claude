// Finished blocks -> HTML for the preview. Every piece of text is escaped here; templates never
// produce markup. The DRAFT header and attorney notes appear only until the attorney approves.

import { escapeHtml as esc } from "../../documents/text.ts";
import { type Out, placeholderText } from "./engine.ts";

export interface RenderOpts {
  approved: boolean;
  title: string;
  version: string;
  generatedAt: string;
}

const lines = (s: string) => esc(s).replace(/\n/g, "<br>");

export function draftHeaderText(o: RenderOpts) {
  return `DRAFT FOR ATTORNEY REVIEW. Not approved, not legal advice, and not to be given to the client or signed. Template ${o.version}; generated ${o.generatedAt.slice(0, 10)}.`;
}

export function toHtml(blocks: Out[], o: RenderOpts): string {
  const out: string[] = [];
  if (!o.approved) out.push(`<div class="ksd-draft-header" data-draft-header="1">${esc(draftHeaderText(o))}</div>`);
  for (const b of blocks) {
    switch (b.t) {
      case "title":
        out.push(`<h1 class="ksd-title">${lines(b.text)}</h1>${b.sub ? `<p class="ksd-sub">${lines(b.sub)}</p>` : ""}`);
        break;
      case "h":
        out.push(`<h2 class="ksd-h">${lines(b.text)}</h2>`);
        break;
      case "p": {
        const cls = ["ksd-p", b.center ? "center" : "", b.bold ? "bold" : "", b.indent ? `indent-${Math.min(3, b.indent)}` : ""].filter(Boolean).join(" ");
        out.push(`<p class="${cls}">${b.lead ? `<strong>${lines(b.lead)}</strong> ` : ""}${lines(b.caps ? b.text.toUpperCase() : b.text)}</p>`);
        break;
      }
      case "sig":
        out.push(
          `<div class="ksd-sig"><div class="ksd-sig-line"></div>${b.name ? `<div class="ksd-sig-name">${lines(b.name)}</div>` : ""}<div class="ksd-sig-label">${lines(b.label)}</div>${b.address ? `<div class="ksd-sig-extra">Address: ______________________________</div>` : ""}</div>`,
        );
        break;
      case "initial":
        out.push(`<p class="ksd-initial"><span>______ Include</span> <span>______ Exclude</span> ${lines(b.text)}</p>`);
        break;
      case "placeholder":
        out.push(`<p class="ksd-placeholder" data-placeholder="1">${lines(placeholderText(b))}</p>`);
        break;
      case "note":
        if (!o.approved) out.push(`<p class="ksd-note">Attorney note: ${lines(b.text)}</p>`);
        break;
      case "break":
        out.push(`<hr class="ksd-break">`);
        break;
      case "space":
        out.push(`<div class="ksd-space ksd-space-${Math.max(1, Math.min(3, Math.round(Number(b.inches))))}" aria-hidden="true"></div>`);
        break;
    }
  }
  return `<article class="ksd-doc">${out.join("\n")}</article>`;
}

export function standaloneHtml(blocks: Out[], o: RenderOpts): string {
  const css = `body{font-family:"Times New Roman",serif;font-size:12pt;line-height:1.5;max-width:6.5in;margin:1in auto;color:#000}
.ksd-title{text-align:center;font-size:14pt}.ksd-sub{text-align:center}.ksd-h{text-align:center;font-size:12pt}
.indent-1{margin-left:.5in}.indent-2{margin-left:1in}.indent-3{margin-left:1.5in}.bold{font-weight:bold}
.ksd-sig{margin:28pt 0 8pt;width:3.5in}.ksd-sig-line{border-bottom:1px solid #000;height:18pt}
.ksd-placeholder{background:#ffef9e;border:1px dashed #a07800;padding:6pt}.ksd-note{background:#e8f0ff;padding:4pt;font-size:10pt}
.ksd-draft-header{border:2px solid #b00;color:#b00;padding:6pt;font-weight:bold;margin-bottom:12pt}.ksd-break{page-break-after:always;border:0}.ksd-space-1{height:1in}.ksd-space-2{height:2in}.ksd-space-3{height:3in}`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(o.title)}</title><style>${css}</style></head><body>${toHtml(blocks, o)}</body></html>`;
}

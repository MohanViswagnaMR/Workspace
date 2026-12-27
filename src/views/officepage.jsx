/* =========================================================================
   officepage.jsx — "Office Viewer", the .docx / .xlsx / .pptx page
   -------------------------------------------------------------------------
   The built-in plugin for Microsoft Office documents (plugins.jsx imports
   this file as ?raw text and ships it as the 'office-viewer' built-in, so
   this single file IS the plugin source — it may only import 'react').

   WORD (.docx) IS EDITABLE: it opens on a page-style canvas with a
   formatting toolbar and saves straight back to the real file. Excel and
   PowerPoint are read-only previews.

   WHY THE FILE LIVES IN Upload/: a 'file' page keeps its content as a TEXT
   string written straight back to disk. Office formats are ZIP containers of
   XML — round-tripping them through a JS string would corrupt them. So the
   document is stored byte-for-byte in the workspace's Upload/ folder and
   this page holds only a pointer to it.

   HOW SAVING AVOIDS DATA LOSS — the important part. Saving does NOT
   regenerate the document from scratch:
     · every ZIP part except word/document.xml is copied over untouched
       (styles, theme, fonts, images, headers/footers, numbering, metadata);
     · body elements this editor cannot rebuild — anything holding a drawing,
       embedded object or field — are re-emitted as the EXACT original XML;
     · edited paragraphs keep their original w:pPr and every run keeps its
       original w:rPr, so fonts, sizes, colours and spacing survive; only the
       text and the marks you actually toggled change;
     · newly typed text inherits the run properties of its paragraph.
   What this is NOT: a page-layout engine. No page breaks, no image editing,
   no track changes.

   Contract: default-exports a component receiving { data, setData, node, api }.
     data = { localName, name, ext, size }    ← the pointer, written on import
     api.readFile()  → Promise<ArrayBuffer>   ← permission "files:read"
     api.writeFile(bytes) → Promise           ← permission "files:write"
   ========================================================================= */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bold, Italic, Underline, List, ListOrdered, AlignLeft, AlignCenter, AlignRight,
  RemoveFormatting } from 'lucide-react';

const MAX_BYTES = 25 * 1024 * 1024;   // above this, offer download instead
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const XML_NS = 'http://www.w3.org/XML/1998/namespace';

/* ============================================================== zip reader */
/* Minimal ZIP central-directory reader. Sizes come from the central
   directory, never the local header — entries written with a data descriptor
   (general-purpose bit 3) leave the local header's sizes as zero. */
async function unzip(buf) {
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  const u16 = o => dv.getUint16(o, true);
  const u32 = o => dv.getUint32(o, true);

  let eocd = -1;
  for (let i = buf.byteLength - 22, stop = Math.max(0, buf.byteLength - 65558); i >= stop; i--) {
    if (u32(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a valid Office file (no ZIP directory found).');

  const count = u16(eocd + 10);
  let p = u32(eocd + 16);
  const entries = [];
  for (let i = 0; i < count && p + 46 <= buf.byteLength; i++) {
    if (u32(p) !== 0x02014b50) break;
    const nLen = u16(p + 28), eLen = u16(p + 30), cLen = u16(p + 32);
    entries.push({
      name: new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nLen)),
      method: u16(p + 10), cSize: u32(p + 20), uSize: u32(p + 24), local: u32(p + 42),
    });
    p += 46 + nLen + eLen + cLen;
  }

  const files = {};
  for (const e of entries) {
    if (e.name.endsWith('/') || !e.uSize) continue;
    if (u32(e.local) !== 0x04034b50) continue;
    const dataAt = e.local + 30 + u16(e.local + 26) + u16(e.local + 28);
    const raw = u8.subarray(dataAt, dataAt + e.cSize);
    if (e.method === 0) { files[e.name] = raw; continue; }
    if (e.method !== 8) continue;                       // only stored + deflate
    files[e.name] = await inflateRaw(raw);
  }
  return files;
}

const inflateRaw = async bytes => new Uint8Array(await new Response(
  new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
).arrayBuffer());

const deflateRaw = async bytes => new Uint8Array(await new Response(
  new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'))
).arrayBuffer());

/* ============================================================== zip writer */
let CRC_T = null;
function crc32(buf) {
  if (!CRC_T) {
    CRC_T = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      CRC_T[n] = c >>> 0;
    }
  }
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_T[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

/* Rebuild a ZIP from { name: Uint8Array }, deflating every entry. Insertion
   order is preserved, so the package keeps its original part order. */
async function rezip(files) {
  const enc = new TextEncoder();
  const n2 = v => { const b = new Uint8Array(2); b[0] = v & 255; b[1] = (v >>> 8) & 255; return b; };
  const n4 = v => { const b = new Uint8Array(4);
    b[0] = v & 255; b[1] = (v >>> 8) & 255; b[2] = (v >>> 16) & 255; b[3] = (v >>> 24) & 255; return b; };
  const parts = [], central = [];
  let off = 0;
  const push = arr => { for (const a of arr) { parts.push(a); off += a.length; } };

  for (const [name, bytes] of Object.entries(files)) {
    const nm = enc.encode(name);
    const data = await deflateRaw(bytes);
    const crc = crc32(bytes);
    central.push({ nm, crc, cSize: data.length, uSize: bytes.length, off });
    push([n4(0x04034b50), n2(20), n2(0), n2(8), n2(0), n2(0),
      n4(crc), n4(data.length), n4(bytes.length), n2(nm.length), n2(0), nm, data]);
  }
  const cdStart = off;
  for (const c of central)
    push([n4(0x02014b50), n2(20), n2(20), n2(0), n2(8), n2(0), n2(0),
      n4(c.crc), n4(c.cSize), n4(c.uSize), n2(c.nm.length), n2(0), n2(0), n2(0), n2(0),
      n4(0), n4(c.off), c.nm]);
  push([n4(0x06054b50), n2(0), n2(0), n2(central.length), n2(central.length),
    n4(off - cdStart), n4(cdStart), n2(0)]);

  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/* ============================================================== xml helpers */
const parseXml = bytes => {
  const doc = new DOMParser().parseFromString(
    typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes), 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('Malformed XML inside the document.');
  return doc;
};
/* Namespace-prefix agnostic lookups — OOXML prefixes are conventional, the
   local names are not. '*' matches any namespace. */
const all = (el, name) => el ? [...el.getElementsByTagNameNS('*', name)] : [];
const first = (el, name) => all(el, name)[0] || null;
const kids = (el, name) => el ? [...el.children].filter(c => c.localName === name) : [];
const attr = (el, name) => {
  if (!el) return null;
  for (const a of el.attributes) if (a.localName === name) return a.value;
  return null;
};
const runText = el => all(el, 't').map(t => t.textContent).join('');
const onFlag = (rPr, name) => {
  const el = rPr ? kids(rPr, name)[0] : null;
  if (!el) return false;
  const v = attr(el, 'val');
  return v === null || v === '1' || v === 'true' || v === 'on';
};
const esc = s => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/* w:rPr children have a schema-mandated order; keep it so the file stays
   valid for strict consumers, not just Word. */
const RPR_ORDER = ['rStyle', 'rFonts', 'b', 'bCs', 'i', 'iCs', 'caps', 'smallCaps',
  'strike', 'dstrike', 'outline', 'shadow', 'emboss', 'imprint', 'noProof',
  'snapToGrid', 'vanish', 'webHidden', 'color', 'spacing', 'w', 'kern', 'position',
  'sz', 'szCs', 'highlight', 'u', 'effect', 'bdr', 'shd', 'fitText', 'vertAlign',
  'rtl', 'cs', 'em', 'lang', 'eastAsianLayout', 'specVanish', 'oMath'];
const sortRPr = rPr => {
  const rank = c => { const i = RPR_ORDER.indexOf(c.localName); return i < 0 ? 999 : i; };
  [...rPr.children].sort((a, b) => rank(a) - rank(b)).forEach(c => rPr.appendChild(c));
};
/* Toggle a boolean run property, creating or removing the child element. */
function setRunFlag(doc, rPr, name, on, val) {
  const existing = kids(rPr, name)[0];
  if (!on) { if (existing) rPr.removeChild(existing); return; }
  const el = existing || doc.createElementNS(W_NS, 'w:' + name);
  if (val) el.setAttributeNS(W_NS, 'w:val', val);
  if (!existing) rPr.appendChild(el);
  sortRPr(rPr);
}

/* ================================================================ docx read */
/* Runs are direct children of w:p, but hyperlinks / revisions / smart tags
   wrap them — collect in document order, skipping the properties element. */
const collectRuns = (el, out = []) => {
  for (const ch of el.children) {
    if (ch.localName === 'r') out.push(ch);
    else if (ch.localName !== 'pPr') collectRuns(ch, out);
  }
  return out;
};
const dropChars = (runs, n) => {
  const out = [];
  for (const r of runs) {
    if (n <= 0) { out.push(r); continue; }
    if (r.text.length <= n) { n -= r.text.length; continue; }
    out.push({ ...r, text: r.text.slice(n) }); n = 0;
  }
  return out;
};
const BULLET_RE = /^[\s ]*(?:[•‣◦▪·●○]|[-*+](?=[\s ]))[\s ]*/;
/* Literal numbering ("\t1\tDesign review", "1. Design review"). The separator
   must be a tab or real punctuation, so prose opening with a number
   ("12 monkeys") is never mistaken for a list. */
const ORDERED_RE = /^[\t ]*(\d{1,3})(?:[.)][\t ]+|\t+)/;
/* Body content this editor cannot faithfully rebuild — such a paragraph is
   preserved as its original XML instead of being modelled. */
const OPAQUE = ['drawing', 'pict', 'object', 'oleObject', 'fldChar', 'instrText',
  'footnoteReference', 'endnoteReference', 'commentReference'];

/* Word expresses structure in TWO ways and real files mix them:
     · NAMED STYLES — <w:pStyle w:val="Heading1">, <w:numPr> for lists.
     · DIRECT FORMATTING — no styles: a heading is just a bigger bold run
       (<w:sz w:val="48"/><w:b/>) and a bullet is a literal "•" character.
   Styles win; otherwise the size/bold and bullet heuristics recover it. */
function readDocx(files) {
  const xml = files['word/document.xml'];
  if (!xml) throw new Error('Not a Word document (word/document.xml is missing).');
  const doc = parseXml(xml);
  const body = first(doc.documentElement, 'body');
  if (!body) throw new Error('The document has no body.');

  const listStyles = new Set(['listparagraph', 'listbullet', 'listnumber']);

  const readPara = (p, index) => {
    const pPr = kids(p, 'pPr')[0];
    const style = attr(pPr ? kids(pPr, 'pStyle')[0] : null, 'val') || '';
    const outline = attr(pPr ? kids(pPr, 'outlineLvl')[0] : null, 'val');
    const pSize = +(attr(pPr ? kids(kids(pPr, 'rPr')[0] || pPr, 'sz')[0] : null, 'val') || 0);
    const align = attr(pPr ? kids(pPr, 'jc')[0] : null, 'val') || '';

    /* Boldness is measured by CHARACTERS, not by "every run" — editing a
       heading almost always leaves one unbolded word in it, and an all-or-
       nothing test would then silently lose the heading on the next open. */
    let runs = [], size = 0, seen = false, n = 0, boldLen = 0, textLen = 0;
    for (const r of collectRuns(p)) {
      const rPr = kids(r, 'rPr')[0];
      let text = '';
      for (const c of r.children) {
        if (c.localName === 't') text += c.textContent;
        else if (c.localName === 'tab') text += '\t';
        else if (c.localName === 'br' || c.localName === 'cr') text += '\n';
      }
      const sz = +(attr(rPr ? kids(rPr, 'sz')[0] : null, 'val') || 0) || pSize;
      const b = onFlag(rPr, 'b'), i = onFlag(rPr, 'i'), u = !!(rPr && kids(rPr, 'u')[0]);
      if (text.trim()) {
        seen = true;
        const len = text.trim().length;
        textLen += len;
        if (b) boldLen += len;
        if (sz) size = Math.max(size, sz);
      }
      if (text) runs.push({ text, b, i, u, key: index + ':' + (n++), rPr: rPr || null });
    }
    const bold = seen && textLen > 0 && boldLen / textLen >= 0.6;
    let text = runs.map(r => r.text).join('');

    let level = 0;
    if (/^Title$/i.test(style)) level = 1;
    else { const h = style.match(/^Heading\s*(\d)$/i); if (h) level = Math.min(+h[1], 4); }
    if (!level && outline != null && +outline >= 0 && +outline < 9) level = Math.min(+outline + 1, 4);
    const styled = level > 0;

    let list = (pPr && kids(pPr, 'numPr')[0]) || listStyles.has(style.toLowerCase()) ? 'ul' : null;
    let ord = null;
    if (!styled && !list) {
      const bm = BULLET_RE.exec(text);
      const om = bm ? null : ORDERED_RE.exec(text);
      if (bm && text.slice(bm[0].length).trim()) {
        list = 'ul'; runs = dropChars(runs, bm[0].length); text = text.slice(bm[0].length);
      } else if (om && text.slice(om[0].length).trim()) {
        list = 'ol'; ord = +om[1];
        runs = dropChars(runs, om[0].length); text = text.slice(om[0].length);
      }
    }

    return { t: 'p', el: p, index, kind: styled ? 'h' : list ? 'li' : 'p',
      level, list, ord, align, runs, text, size: seen ? size : 0,
      bold, styled, quote: /quote/i.test(style) };
  };

  const nodes = [];
  let sectPr = null;
  for (const el of body.children) {
    if (el.localName === 'sectPr') { sectPr = el; continue; }
    if (el.localName === 'p') {
      if (OPAQUE.some(o => all(el, o).length)) { nodes.push({ t: 'raw', el }); continue; }
      nodes.push(readPara(el, nodes.length));
    } else if (el.localName === 'tbl') {
      const rows = kids(el, 'tr').map(tr => kids(tr, 'tc').map(tc => ({
        text: kids(tc, 'p').map(runText).join('\n').trim(), el: tc })));
      nodes.push({ t: 'tbl', el, rows });
    } else nodes.push({ t: 'raw', el });
  }

  /* Heading pass for DIRECTLY FORMATTED documents: body size is whichever
     size most text uses; bigger AND fully bold is a heading, largest first. */
  const sizes = nodes.filter(b => b.t === 'p' && b.size).map(b => b.size);
  if (sizes.length) {
    const freq = {};
    for (const s of sizes) freq[s] = (freq[s] || 0) + 1;
    const bodySize = +Object.keys(freq).sort((a, b) => freq[b] - freq[a] || b - a)[0];
    const promotable = b => b.t === 'p' && b.kind === 'p' && !b.styled && !b.quote
      && b.bold && b.size > bodySize;
    const ranks = [...new Set(nodes.filter(promotable).map(b => b.size))].sort((a, b) => b - a);
    if (ranks.length) for (const b of nodes) {
      if (!promotable(b)) continue;
      b.kind = 'h';
      b.level = Math.min(ranks.indexOf(b.size) + 1, 4);
    }
  }

  const words = nodes.reduce((n, b) =>
    n + (b.text ? b.text.split(/\s+/).filter(Boolean).length : 0), 0);
  return { type: 'docx', doc, body, nodes, sectPr, words, files };
}

/* ============================================================ docx → HTML */
/* Editable HTML. Every block carries data-p (its body-node index) and every
   run a data-r key, so saving can recover the original w:pPr / w:rPr. */
function docxToHtml(docx) {
  const runHtml = r => {
    let h = esc(r.text).replace(/\n/g, '<br>');
    if (r.u) h = `<u>${h}</u>`;
    if (r.i) h = `<i>${h}</i>`;
    if (r.b) h = `<b>${h}</b>`;
    return `<span data-r="${esc(r.key)}">${h}</span>`;
  };
  const inner = n => n.runs.length ? n.runs.map(runHtml).join('') : '<br>';
  const styleOf = n => n.align
    ? ` style="text-align:${n.align === 'both' ? 'justify' : esc(n.align)}"` : '';

  const out = [];
  for (let i = 0; i < docx.nodes.length; i++) {
    const n = docx.nodes[i];
    if (n.t === 'raw') {
      const label = all(n.el, 'drawing').length || all(n.el, 'pict').length ? 'image'
        : all(n.el, 'object').length || all(n.el, 'oleObject').length ? 'embedded object'
        : 'field';
      out.push(`<div class="ofc-keep" contenteditable="false" data-p="${i}" `
        + `title="Preserved exactly as it is — this editor never modifies it">`
        + `🔒 ${label} — kept unchanged</div>`);
      continue;
    }
    if (n.t === 'tbl') {
      out.push(`<table class="ofc-t" data-p="${i}"><tbody>` + n.rows.map((r, ri) =>
        '<tr>' + r.map((c, ci) =>
          `<td data-c="${ri}.${ci}">${esc(c.text).replace(/\n/g, '<br>') || '<br>'}</td>`
        ).join('') + '</tr>').join('') + '</tbody></table>');
      continue;
    }
    if (n.kind === 'li') {
      const tag = n.list === 'ol' ? 'ol' : 'ul';
      const startOrd = n.ord;
      const items = [];
      while (i < docx.nodes.length && docx.nodes[i].kind === 'li'
             && (docx.nodes[i].list === 'ol') === (n.list === 'ol')) {
        const it = docx.nodes[i];
        items.push(`<li data-p="${i}"${styleOf(it)}>${inner(it)}</li>`);
        i++;
      }
      i--;
      out.push(`<${tag}${tag === 'ol' && startOrd > 1 ? ` start="${startOrd}"` : ''}>`
        + items.join('') + `</${tag}>`);
      continue;
    }
    const tag = n.kind === 'h' ? 'h' + Math.min(Math.max(n.level, 1), 4) : 'p';
    const cls = n.quote ? ' class="ofc-q"' : '';
    out.push(`<${tag} data-p="${i}"${cls}${styleOf(n)}>${inner(n)}</${tag}>`);
  }
  return out.join('\n') || '<p><br></p>';
}

/* ============================================================ HTML → docx */
/* Walk the edited DOM and rebuild word/document.xml, cloning the original
   w:pPr / w:rPr so formatting this editor doesn't model still survives. */
function htmlToDocumentXml(docx, root) {
  const doc = docx.doc;
  const nodes = docx.nodes;
  const at = i => (i != null && nodes[i]) || null;

  /* which run properties a piece of text should carry */
  const rprFor = (key, para) => {
    if (key) {
      const [pi, ri] = String(key).split(':');
      const r = nodes[+pi] && nodes[+pi].runs && nodes[+pi].runs[+ri];
      if (r && r.rPr) return r.rPr;
    }
    // typed text with no origin inherits the paragraph's first styled run
    const src = para && para.runs && para.runs.find(r => r.rPr);
    return src ? src.rPr : null;
  };

  /* collect {text|br, b, i, u, key} pieces from a block element */
  const pieces = (el, fmt = {}, out = []) => {
    for (const ch of el.childNodes) {
      if (ch.nodeType === 3) { if (ch.nodeValue) out.push({ ...fmt, text: ch.nodeValue }); continue; }
      if (ch.nodeType !== 1) continue;
      const tag = ch.tagName.toLowerCase();
      if (tag === 'br') { out.push({ ...fmt, br: true }); continue; }
      const f = { ...fmt };
      if (tag === 'b' || tag === 'strong') f.b = true;
      if (tag === 'i' || tag === 'em') f.i = true;
      if (tag === 'u' || tag === 'ins') f.u = true;
      const st = ch.style || {};
      if (/bold|[7-9]00/.test(st.fontWeight || '')) f.b = true;
      if ((st.fontStyle || '') === 'italic') f.i = true;
      if (/underline/.test(st.textDecoration || st.textDecorationLine || '')) f.u = true;
      if (ch.dataset && ch.dataset.r) f.key = ch.dataset.r;
      pieces(ch, f, out);
    }
    return out;
  };

  /* `demote` strips the size/bold of a heading that was only directly
     formatted — see buildPara. */
  const makeRun = (piece, para, demote) => {
    const r = doc.createElementNS(W_NS, 'w:r');
    const src = rprFor(piece.key, para);
    let rPr = src ? src.cloneNode(true) : null;
    const wantB = demote ? false : !!piece.b;
    if (!rPr && (wantB || piece.i || piece.u)) rPr = doc.createElementNS(W_NS, 'w:rPr');
    if (rPr) {
      if (demote) for (const k of ['sz', 'szCs', 'bCs']) {
        const e = kids(rPr, k)[0];
        if (e) rPr.removeChild(e);
      }
      setRunFlag(doc, rPr, 'b', wantB);
      setRunFlag(doc, rPr, 'i', !!piece.i);
      setRunFlag(doc, rPr, 'u', !!piece.u, 'single');
      r.appendChild(rPr);
    }
    if (piece.br) { r.appendChild(doc.createElementNS(W_NS, 'w:br')); return r; }
    // Word stores tabs as elements, so split the text around them
    String(piece.text).split('\t').forEach((part, ix) => {
      if (ix) r.appendChild(doc.createElementNS(W_NS, 'w:tab'));
      if (!part) return;
      const t = doc.createElementNS(W_NS, 'w:t');
      t.setAttributeNS(XML_NS, 'xml:space', 'preserve');
      t.textContent = part;
      r.appendChild(t);
    });
    return r;
  };

  /* one block element (p / h1..h4 / li) → a w:p */
  const buildPara = (el, listTag, lastTemplate) => {
    const idx = el.dataset && el.dataset.p != null ? +el.dataset.p : null;
    const orig = at(idx);
    const template = (orig && orig.t === 'p' && orig.el) || lastTemplate;
    let p;
    if (template) {
      p = template.cloneNode(true);
      // keep only the properties element; runs are rebuilt below
      [...p.children].forEach(c => { if (c.localName !== 'pPr') p.removeChild(c); });
    } else p = doc.createElementNS(W_NS, 'w:p');

    let pPr = kids(p, 'pPr')[0];
    const needPPr = () => {
      if (!pPr) { pPr = doc.createElementNS(W_NS, 'w:pPr'); p.insertBefore(pPr, p.firstChild); }
      return pPr;
    };

    /* Heading level ⇄ pStyle. Only the built-in Heading-N and Title styles are
       touched, so custom paragraph styles stay. Written ONLY when the level
       actually changed, so a document that expresses its headings with direct
       formatting is never silently converted to named styles. */
    const tag = el.tagName.toLowerCase();
    const wantLevel = /^h([1-4])$/.test(tag) ? +tag[1] : 0;
    const wasLevel = orig && orig.t === 'p' ? orig.level : 0;
    const styleEl = pPr ? kids(pPr, 'pStyle')[0] : null;
    const curStyle = attr(styleEl, 'val') || '';
    if (wantLevel && wantLevel !== wasLevel) {
      let s = kids(needPPr(), 'pStyle')[0];
      if (!s) { s = doc.createElementNS(W_NS, 'w:pStyle'); needPPr().insertBefore(s, needPPr().firstChild); }
      s.setAttributeNS(W_NS, 'w:val', 'Heading' + wantLevel);
    } else if (!wantLevel && styleEl && /^(Heading\s*\d|Title)$/i.test(curStyle)) {
      pPr.removeChild(styleEl);
    }
    /* Demoting a heading that was only DIRECTLY formatted (bigger + bold, no
       style) must drop that formatting too, or it would still look like a
       heading — which is not what choosing "Body text" means. */
    const demote = !wantLevel && wasLevel > 0 && !!orig && !orig.styled;

    // alignment
    const align = (el.style && el.style.textAlign) || '';
    const jc = pPr ? kids(pPr, 'jc')[0] : null;
    if (align && align !== 'start' && align !== 'left') {
      const e = jc || doc.createElementNS(W_NS, 'w:jc');
      e.setAttributeNS(W_NS, 'w:val', align === 'justify' ? 'both' : align);
      if (!jc) needPPr().appendChild(e);
    } else if (jc) pPr.removeChild(jc);

    let list = pieces(el).filter(x => x.br || x.text);
    /* A LONE <br> is contentEditable's placeholder for an empty block, not a
       real line break — emitting w:br for it would add a blank line to the
       document on every single save. */
    if (list.length === 1 && list[0].br && !list[0].text) list = [];
    const runs = [];
    /* List markers. Real w:numPr survives untouched because pPr was cloned.
       Everything else needs a LITERAL marker written back: reading strips the
       "•" glyph out of the runs, so without this a bulleted document would
       come back as plain paragraphs. New items get one for the same reason —
       real numbering would need a matching entry in numbering.xml. */
    const hadNum = !!(pPr && kids(pPr, 'numPr')[0]);
    if (listTag && !hadNum) {
      const marker = listTag === 'ol' ? ((el.dataset && el.dataset.n) || '1') + '.\t' : '•\t';
      runs.push(makeRun({ text: marker, key: list[0] && list[0].key }, orig, demote));
    }
    for (const piece of list) runs.push(makeRun(piece, orig, demote));
    if (!runs.length) runs.push(makeRun({ text: '' }, orig, demote));
    runs.forEach(r => p.appendChild(r));
    return { p, template: template || p };
  };

  /* a table: clone the original and replace each cell's text in place, so
     borders, widths and shading are untouched */
  const buildTable = el => {
    const idx = el.dataset && el.dataset.p != null ? +el.dataset.p : null;
    const orig = at(idx);
    if (!orig || orig.t !== 'tbl') return null;
    const tbl = orig.el.cloneNode(true);
    const trs = kids(tbl, 'tr');
    [...el.querySelectorAll('td')].forEach(td => {
      const ref = String(td.dataset.c || '').split('.');
      const tr = trs[+ref[0]];
      const tc = tr && kids(tr, 'tc')[+ref[1]];
      if (!tc) return;
      const paras = kids(tc, 'p');
      const keep = paras[0];
      if (!keep) return;
      paras.slice(1).forEach(x => tc.removeChild(x));
      const cellPara = { runs: collectRuns(keep).map(r => ({ rPr: kids(r, 'rPr')[0] || null })) };
      [...keep.children].forEach(c => { if (c.localName !== 'pPr') keep.removeChild(c); });
      const text = td.innerText != null ? td.innerText : td.textContent;
      keep.appendChild(makeRun({ text: String(text).replace(/\n+$/, '') }, cellPara));
    });
    return tbl;
  };

  /* walk the editor's top level in document order */
  const built = [];
  let lastTemplate = null;
  const handleBlock = (el, listTag) => {
    if (el.dataset && el.dataset.p != null) {
      const orig = at(+el.dataset.p);
      if (orig && orig.t === 'raw') { built.push(orig.el.cloneNode(true)); return; }
    }
    const r = buildPara(el, listTag, lastTemplate);
    lastTemplate = r.template;
    built.push(r.p);
  };
  for (const el of root.children) {
    const tag = el.tagName.toLowerCase();
    if (tag === 'ul' || tag === 'ol') {
      let n = +(el.getAttribute('start') || 1);
      for (const li of el.children) {
        if (li.tagName.toLowerCase() !== 'li') continue;
        li.dataset.n = String(n++);
        handleBlock(li, tag);
      }
      continue;
    }
    if (tag === 'table') { const t = buildTable(el); if (t) built.push(t); continue; }
    handleBlock(el, null);
  }

  // swap the body contents, keeping the section properties last
  const body = docx.body;
  [...body.children].forEach(c => body.removeChild(c));
  built.forEach(c => body.appendChild(c));
  if (docx.sectPr) body.appendChild(docx.sectPr);

  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n'
    + new XMLSerializer().serializeToString(doc.documentElement);
}

/* Serialize the edited document into a complete .docx, preserving every other
   part of the original package byte-for-byte. */
async function buildDocx(docx, root) {
  const xml = htmlToDocumentXml(docx, root);
  const files = { ...docx.files };
  files['word/document.xml'] = new TextEncoder().encode(xml);
  return rezip(files);
}

/* ==================================================================== xlsx */
function readXlsx(files) {
  const wb = files['xl/workbook.xml'];
  if (!wb) throw new Error('Not an Excel workbook (xl/workbook.xml is missing).');

  const shared = files['xl/sharedStrings.xml']
    ? all(parseXml(files['xl/sharedStrings.xml']).documentElement, 'si').map(runText)
    : [];

  const rels = {};
  if (files['xl/_rels/workbook.xml.rels'])
    for (const r of all(parseXml(files['xl/_rels/workbook.xml.rels']).documentElement, 'Relationship')) {
      const t = attr(r, 'Target') || '';
      rels[attr(r, 'Id')] = 'xl/' + t.replace(/^\/?xl\//, '').replace(/^\//, '');
    }

  const colOf = ref => {
    const m = /^([A-Z]+)/.exec(ref || '');
    if (!m) return 0;
    return [...m[1]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
  };

  const sheets = all(parseXml(wb).documentElement, 'sheet').map(s => {
    const name = attr(s, 'name') || 'Sheet';
    const path = rels[attr(s, 'id')];
    const part = path && files[path];
    if (!part) return { name, rows: [], cols: 0 };
    const data = first(parseXml(part).documentElement, 'sheetData');
    let cols = 0;
    const rows = kids(data, 'row').map(r => {
      const cells = [];
      let last = -1;   // the r= reference is optional — refless cells follow the previous one
      for (const c of kids(r, 'c')) {
        const ref = attr(c, 'r');
        const ci = ref ? colOf(ref) : last + 1;
        last = ci;
        const t = attr(c, 't');
        let v;
        if (t === 's') v = shared[+first(c, 'v')?.textContent] ?? '';
        else if (t === 'inlineStr') v = runText(c);
        else v = first(c, 'v')?.textContent ?? '';
        cells[ci] = String(v);
        cols = Math.max(cols, ci + 1);
      }
      return cells;
    });
    return { name, rows, cols };
  });
  if (!sheets.length) throw new Error('The workbook has no sheets.');
  return { type: 'xlsx', sheets };
}

/* ==================================================================== pptx */
function readPptx(files) {
  const paths = Object.keys(files)
    .filter(n => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => (+a.match(/(\d+)/)[1]) - (+b.match(/(\d+)/)[1]));
  if (!paths.length) throw new Error('Not a PowerPoint file (no slides found).');

  return { type: 'pptx', slides: paths.map((p, i) => {
    const root = parseXml(files[p]).documentElement;
    const frames = all(root, 'sp').map(sp => ({
      title: /title/i.test(attr(first(sp, 'ph'), 'type') || ''),
      lines: all(sp, 'p').map(runText).filter(t => t.trim()),
    })).filter(f => f.lines.length);
    /* Speaker notes are bound by each slide's OWN relationships part —
       notesSlideN.xml is numbered by creation order, not slide order, so a
       deck where only slide 5 has notes stores them as notesSlide1.xml. Only
       fall back to index-matching when the rels part itself is missing. */
    const relsPath = p.replace(/slides\/(slide\d+\.xml)$/, 'slides/_rels/$1.rels');
    let notesPath = files[relsPath] ? null : `ppt/notesSlides/notesSlide${i + 1}.xml`;
    if (files[relsPath]) {
      for (const r of all(parseXml(files[relsPath]).documentElement, 'Relationship')) {
        if (!/notesSlide$/.test(attr(r, 'Type') || '')) continue;
        const t = attr(r, 'Target') || '';
        notesPath = t.startsWith('../') ? 'ppt/' + t.slice(3)   // usual relative form
          : t.startsWith('/') ? t.slice(1)                      // package-absolute
          : 'ppt/slides/' + t;                                  // sibling-relative
        break;
      }
    }
    const notes = notesPath && files[notesPath]
      ? all(parseXml(files[notesPath]).documentElement, 'p').map(runText)
          .filter(t => t.trim() && t.trim() !== String(i + 1)).join('\n')
      : '';
    const title = frames.find(f => f.title)?.lines[0] || '';
    return { n: i + 1, title, frames: frames.filter(f => !f.title || f.lines.length > 1), notes };
  }) };
}

/* =================================================================== styles */
const CSS = `
.ofc{display:flex;flex-direction:column;height:100%;min-height:0;}
.page-scroll:has(.ofc){display:flex;flex-direction:column;overflow:hidden;}
.page-wrap:has(> .ofc){flex:1;min-height:0;display:flex;flex-direction:column;
  max-width:none;padding:0;}
.ofc-bar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;flex-shrink:0;
  padding:9px 16px;border-bottom:1px solid var(--border);background:var(--bg);}
.ofc-ic{font-size:22px;line-height:1;}
.ofc-name{font-weight:650;font-size:14px;color:var(--text);word-break:break-all;}
.ofc-meta{font-size:11.5px;color:var(--text-3);margin-top:1px;}
.ofc-spacer{flex:1;}
.ofc-btn{font-size:13px;font-weight:600;min-height:34px;padding:0 16px;border-radius:99px;cursor:pointer;display:inline-flex;align-items:center;
  border:1px solid var(--border);color:var(--text);background:var(--bg-card);
  text-decoration:none;white-space:nowrap;}
.ofc-btn:hover{border-color:var(--accent);color:var(--accent);}
.ofc-btn[disabled]{opacity:.55;cursor:default;}
.ofc-btn.primary[disabled]{background:none;border-color:color-mix(in srgb,var(--text) 14%,transparent);color:var(--text-3);}
.ofc-btn.primary{background:var(--accent);border-color:var(--accent);color:#fff;}
.ofc-btn.primary:hover{opacity:.9;color:#fff;}
.ofc-dirty{font-size:12.5px;color:var(--text-3);margin-right:8px;}
.ofc-dirty.on{color:var(--accent);font-weight:600;}

/* ---- formatting toolbar ---- */
.ofc-tools{display:flex;align-items:center;gap:2px;flex-wrap:wrap;flex-shrink:0;
  padding:8px 14px;border-bottom:1px solid color-mix(in srgb,var(--text) 8%,transparent);}
.ofc-tool{width:34px;height:34px;border-radius:10px;cursor:pointer;border:0;background:none;
  color:var(--text-2);display:inline-flex;align-items:center;justify-content:center;
  transition:background .2s,color .2s,transform .4s cubic-bezier(.2,.9,.2,1);}
.ofc-tool:hover{background:color-mix(in srgb,var(--text) 8%,transparent);color:var(--text);}
.ofc-tool:active{transform:scale(.9);}
.ofc-tool.on{background:color-mix(in srgb,var(--accent) 20%,transparent);color:var(--accent);}
.ofc-sep{width:1px;height:18px;background:color-mix(in srgb,var(--text) 14%,transparent);margin:0 6px;}
.ofc-sel{height:34px;border-radius:10px;border:1px solid color-mix(in srgb,var(--text) 14%,transparent);
  background:transparent;color:var(--text);font:inherit;font-size:13px;font-weight:550;padding:0 8px;}

/* ---- the page canvas ---- */
.ofc-canvas{flex:1;min-height:0;overflow:auto;padding:28px 20px 60px;}
.ofc-page{max-width:816px;margin:0 auto;background:#fff;color:#1a1a1a;
  padding:76px 84px;border-radius:6px;
  box-shadow:0 1px 3px rgba(0,0,0,.2),0 24px 60px -20px rgba(0,0,0,.5);
  font-family:'Calibri','Carlito',-apple-system,'Segoe UI',sans-serif;
  font-size:15px;line-height:1.5;outline:none;min-height:560px;}
body.dark .ofc-page{background:#f7f7f7;}
.ofc-page h1,.ofc-page h2,.ofc-page h3,.ofc-page h4{
  font-family:'Calibri Light','Carlito',-apple-system,'Segoe UI',sans-serif;
  color:#1f3864;line-height:1.25;margin:1.2em 0 .35em;font-weight:600;}
.ofc-page h1{font-size:2em;} .ofc-page h2{font-size:1.5em;}
.ofc-page h3{font-size:1.22em;} .ofc-page h4{font-size:1.05em;}
.ofc-page p,.ofc-page li{margin:.62em 0;white-space:pre-wrap;}
.ofc-page ul,.ofc-page ol{margin:.62em 0;padding-left:1.6em;}
.ofc-page .ofc-q{border-left:3px solid #c8c8c8;padding-left:14px;color:#555;font-style:italic;}
.ofc-page table.ofc-t{border-collapse:collapse;margin:1em 0;width:100%;}
.ofc-page table.ofc-t td{border:1px solid #bfbfbf;padding:6px 9px;vertical-align:top;
  white-space:pre-wrap;}
.ofc-keep{margin:.7em 0;padding:8px 12px;border:1px dashed #bbb;border-radius:6px;
  background:#f4f4f4;color:#666;font-size:12.5px;user-select:none;}
.ofc-status{display:flex;align-items:center;gap:16px;flex-shrink:0;padding:5px 16px;
  border-top:1px solid var(--border);font-size:11.5px;color:var(--text-3);background:var(--bg);}

/* ---- read-only previews ---- */
.ofc-ro{flex:1;min-height:0;overflow:auto;padding:24px 22px 60px;}
.ofc-ro-in{max-width:900px;margin:0 auto;}
.ofc-note{font-size:12.5px;color:var(--text-3);margin:0 0 16px;}
.ofc-msg{border:1px solid var(--border);background:var(--bg-card);border-radius:10px;
  padding:20px 22px;color:var(--text-2);font-size:13.5px;line-height:1.6;
  margin:24px auto;max-width:640px;}
.ofc-msg b{color:var(--text);display:block;margin-bottom:6px;font-size:14px;}
.ofc-msg code{font-family:var(--mono);font-size:12px;}
.ofc-tabs{display:flex;gap:4px;flex-wrap:wrap;margin-bottom:12px;}
.ofc-tab{font-size:12.5px;font-weight:600;padding:6px 13px;border-radius:7px;
  border:1px solid transparent;background:none;color:var(--text-3);cursor:pointer;}
.ofc-tab:hover{color:var(--text);background:var(--bg-hover);}
.ofc-tab.on{color:var(--text);background:var(--bg-card);border-color:var(--border);}
.ofc-sheet{overflow:auto;border:1px solid var(--border);border-radius:9px;
  max-height:70vh;background:var(--bg-card);}
.ofc-sheet table{border-collapse:collapse;width:100%;font-family:var(--mono);font-size:12px;}
.ofc-sheet td,.ofc-sheet th{border:1px solid var(--border);padding:6px 10px;text-align:left;}
.ofc-sheet th{position:sticky;top:0;background:var(--bg-elev);color:var(--text-3);
  font-weight:600;font-size:11px;text-align:center;z-index:1;}
.ofc-sheet td.ofc-rh{position:sticky;left:0;background:var(--bg-elev);
  color:var(--text-3);text-align:center;font-size:11px;width:1px;}
.ofc-slide{border:1px solid var(--border);background:var(--bg-card);
  border-radius:11px;padding:20px 22px;margin-bottom:14px;}
.ofc-sn{font-family:var(--mono);font-size:11px;color:var(--text-3);margin-bottom:8px;}
.ofc-st{font-size:1.15em;font-weight:650;color:var(--text);margin:0 0 10px;}
.ofc-slide ul{margin:0;padding-left:1.3em;}
.ofc-slide li{margin:.3em 0;font-size:13.5px;color:var(--text-2);}
.ofc-notes{margin-top:14px;padding-top:12px;border-top:1px dashed var(--border);
  font-size:12.5px;color:var(--text-3);white-space:pre-wrap;}
`;

/* ============================================================ word editor */
const BLOCK_OPTS = [['p', 'Body text'], ['h1', 'Heading 1'], ['h2', 'Heading 2'],
  ['h3', 'Heading 3'], ['h4', 'Heading 4']];

function DocxEditor({ docx, onSave, saving, dirty, setDirty, readOnly, kind }) {
  const pageRef = useRef(null);
  const [marks, setMarks] = useState({});
  const [block, setBlock] = useState('p');
  const [words, setWords] = useState(docx.words);
  const wordTimer = useRef(0);

  /* Set the HTML ONCE. React must never re-render the editable subtree, or
     every keystroke would destroy the caret. */
  useEffect(() => {
    if (pageRef.current) pageRef.current.innerHTML = docxToHtml(docx);
  }, [docx]);

  /* reflect the caret's formatting in the toolbar */
  const syncToolbar = useCallback(() => {
    const q = n => { try { return document.queryCommandState(n); } catch (_) { return false; } };
    setMarks({ bold: q('bold'), italic: q('italic'), underline: q('underline'),
      ul: q('insertUnorderedList'), ol: q('insertOrderedList'),
      center: q('justifyCenter'), right: q('justifyRight') });
    const sel = window.getSelection();
    let el = sel && sel.anchorNode;
    if (el && el.nodeType === 3) el = el.parentNode;
    while (el && el !== pageRef.current
           && !/^(P|H1|H2|H3|H4|LI|TD)$/.test(el.tagName || '')) el = el.parentNode;
    setBlock(el && /^H[1-4]$/.test(el.tagName || '') ? el.tagName.toLowerCase() : 'p');
  }, []);

  useEffect(() => {
    const h = () => { if (document.activeElement === pageRef.current) syncToolbar(); };
    document.addEventListener('selectionchange', h);
    return () => document.removeEventListener('selectionchange', h);
  }, [syncToolbar]);

  const cmd = (name, val) => {
    pageRef.current?.focus();
    document.execCommand(name, false, val);
    setDirty(true);
    syncToolbar();
  };

  const onInput = () => {
    setDirty(true);
    clearTimeout(wordTimer.current);
    wordTimer.current = setTimeout(() => {
      setWords((pageRef.current?.innerText || '').split(/\s+/).filter(Boolean).length);
    }, 400);
  };

  const save = useCallback(() => { if (pageRef.current) onSave(pageRef.current); }, [onSave]);

  /* Ctrl/⌘+S saves, like every other editor */
  useEffect(() => {
    const el = pageRef.current;
    const h = e => {
      if ((e.metaKey || e.ctrlKey) && (e.key === 's' || e.key === 'S')) {
        e.preventDefault(); e.stopPropagation(); save();
      }
    };
    el?.addEventListener('keydown', h);
    return () => el?.removeEventListener('keydown', h);
  }, [save]);

  const T = ({ id, icon: Icon, title, name, arg }) =>
    <button className={'ofc-tool' + (marks[id] ? ' on' : '')} title={title} aria-label={title}
      aria-pressed={!!marks[id]} onMouseDown={e => e.preventDefault()}
      onClick={() => cmd(name, arg)}><Icon size={16} strokeWidth={2}/></button>;

  return <>
    {!readOnly && <div className="ofc-tools" role="toolbar" aria-label="Formatting">
      <select className="ofc-sel" value={block} title="Paragraph style" aria-label="Paragraph style"
        onChange={e => cmd('formatBlock', e.target.value)}>
        {BLOCK_OPTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
      <span className="ofc-sep"/>
      <T id="bold" icon={Bold} title="Bold (Ctrl/⌘+B)" name="bold"/>
      <T id="italic" icon={Italic} title="Italic (Ctrl/⌘+I)" name="italic"/>
      <T id="underline" icon={Underline} title="Underline (Ctrl/⌘+U)" name="underline"/>
      <span className="ofc-sep"/>
      <T id="ul" icon={List} title="Bulleted list" name="insertUnorderedList"/>
      <T id="ol" icon={ListOrdered} title="Numbered list" name="insertOrderedList"/>
      <span className="ofc-sep"/>
      <T id="alignL" icon={AlignLeft} title="Align left" name="justifyLeft"/>
      <T id="center" icon={AlignCenter} title="Centre" name="justifyCenter"/>
      <T id="right" icon={AlignRight} title="Align right" name="justifyRight"/>
      <span className="ofc-sep"/>
      <button className="ofc-tool" title="Remove formatting" aria-label="Remove formatting"
        onMouseDown={e => e.preventDefault()} onClick={() => cmd('removeFormat')}>
        <RemoveFormatting size={16} strokeWidth={2}/></button>
      <span className="ofc-spacer"/>
      {(dirty || saving) && <span className="ofc-dirty on">{saving ? 'Saving…' : 'Unsaved changes'}</span>}
      <button className="ofc-btn primary" disabled={saving || !dirty} onClick={save}
        title="Save to the .docx file (Ctrl/⌘+S)">{dirty || saving ? 'Save' : 'Saved'}</button>
    </div>}

    <div className="ofc-canvas">
      <div className="ofc-page" ref={pageRef} contentEditable={!readOnly} suppressContentEditableWarning
        spellCheck onInput={onInput} onKeyUp={syncToolbar} onMouseUp={syncToolbar}/>
    </div>

    <div className="ofc-status">
      <span>{words.toLocaleString()} words</span>
      <span>{kind}</span>
      {!readOnly && <span style={{ marginLeft: 'auto' }}>Ctrl/⌘+S saves to the file · only the text body is rewritten</span>}
      {readOnly && <span style={{ marginLeft: 'auto' }}>Preview — switch to Write to edit</span>}
    </div>
  </>;
}

/* ============================================================ read-only UI */
const colName = i => {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s;
  return s;
};

function XlsxView({ doc }) {
  const [tab, setTab] = useState(0);
  const sheet = doc.sheets[Math.min(tab, doc.sheets.length - 1)];
  const cols = Math.max(sheet.cols, 1);
  return <>
    {doc.sheets.length > 1 && <div className="ofc-tabs">
      {doc.sheets.map((s, i) => <button key={i} className={'ofc-tab' + (i === tab ? ' on' : '')}
        onClick={() => setTab(i)}>{s.name}</button>)}
    </div>}
    {sheet.rows.length === 0
      ? <p className="ofc-note">“{sheet.name}” is empty.</p>
      : <div className="ofc-sheet"><table>
          <thead><tr><th/>{Array.from({ length: cols }, (_, c) =>
            <th key={c}>{colName(c)}</th>)}</tr></thead>
          <tbody>{sheet.rows.map((r, ri) => <tr key={ri}>
            <td className="ofc-rh">{ri + 1}</td>
            {Array.from({ length: cols }, (_, c) => <td key={c}>{r[c] ?? ''}</td>)}
          </tr>)}</tbody>
        </table></div>}
  </>;
}

function PptxView({ doc }) {
  return <>{doc.slides.map(s => <div className="ofc-slide" key={s.n}>
    <div className="ofc-sn">SLIDE {s.n}</div>
    {s.title && <h2 className="ofc-st">{s.title}</h2>}
    {s.frames.map((f, i) => <ul key={i}>{f.lines.map((l, k) => <li key={k}>{l}</li>)}</ul>)}
    {!s.title && !s.frames.length && <p className="ofc-note">No text on this slide.</p>}
    {s.notes && <div className="ofc-notes">{s.notes}</div>}
  </div>)}</>;
}

/* ================================================================ component */
const ICONS = { docx: '📝', doc: '📝', xlsx: '📊', xls: '📊', pptx: '📈', ppt: '📈' };
const LABELS = { docx: 'Word document', doc: 'Word document (legacy)',
  xlsx: 'Excel workbook', xls: 'Excel workbook (legacy)',
  pptx: 'PowerPoint presentation', ppt: 'PowerPoint presentation (legacy)' };
const LEGACY = ['doc', 'xls', 'ppt'];

const fmtBytes = b => {
  if (!b) return '';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0, n = b;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return n.toFixed(i > 0 ? 1 : 0) + ' ' + u[i];
};

export default function OfficePage({ data, node, api, readOnly }) {
  const info = data && typeof data === 'object' ? data : {};
  const ext = String(info.ext || '').toLowerCase();
  const name = info.name || node.title || 'document';
  const [state, setState] = useState({ phase: 'loading' });
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const urlRef = useRef(null);

  useEffect(() => {
    if (document.getElementById('ofc-css')) return;
    const el = document.createElement('style');
    el.id = 'ofc-css';
    el.textContent = CSS;
    document.head.appendChild(el);
  }, []);

  const makeUrl = buf => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = URL.createObjectURL(new Blob([buf]));
    return urlRef.current;
  };

  useEffect(() => {
    let alive = true;
    setState({ phase: 'loading' });
    setDirty(false); setErr('');
    (async () => {
      try {
        if (!info.localName && !info.uploadId)
          throw new Error('This page has no document attached to it.');
        const buf = await api.readFile();
        if (!alive) return;
        const url = makeUrl(buf);                 // always offer the original
        if (LEGACY.includes(ext)) { setState({ phase: 'legacy', url }); return; }
        if (buf.byteLength > MAX_BYTES) { setState({ phase: 'toobig', url }); return; }

        const files = await unzip(buf);
        const doc = ext === 'docx' ? readDocx(files)
          : ext === 'xlsx' ? readXlsx(files)
          : ext === 'pptx' ? readPptx(files)
          : (() => { throw new Error(`“.${ext}” isn’t a format this page can show.`); })();
        if (alive) setState({ phase: 'ok', doc, url });
      } catch (e) {
        if (alive) setState({ phase: 'error', msg: String(e?.message || e), url: urlRef.current });
      }
    })();
    return () => { alive = false; };
  }, [info.localName, info.uploadId, ext]);

  useEffect(() => () => { if (urlRef.current) URL.revokeObjectURL(urlRef.current); }, []);

  /* Serialize the edited page and write it back over the real file. */
  const onSave = async root => {
    if (saving) return;
    setSaving(true); setErr('');
    try {
      const bytes = await buildDocx(state.doc, root);
      await api.writeFile(bytes);
      makeUrl(bytes);                              // the download follows the save
      setDirty(false);
    } catch (e) {
      setErr(String(e?.message || e));
    } finally { setSaving(false); }
  };

  const doc = state.doc;
  const summary = !doc ? ''
    : doc.type === 'docx' ? `${doc.words} words`
    : doc.type === 'xlsx' ? `${doc.sheets.length} sheet${doc.sheets.length === 1 ? '' : 's'}`
    : `${doc.slides.length} slide${doc.slides.length === 1 ? '' : 's'}`;
  const editing = state.phase === 'ok' && doc.type === 'docx';

  return <div className="ofc">
    {/* the shell's tab and top bar already name the file — this bar shows only
        while there is no document on screen (loading, legacy, too big, error) */}
    {state.phase !== 'ok' && <div className="ofc-bar">
      <span className="ofc-ic">{ICONS[ext] || '📄'}</span>
      <div style={{ minWidth: 0 }}>
        <div className="ofc-name">{name}</div>
        <div className="ofc-meta">{LABELS[ext] || '.' + ext}{info.size ? ' · ' + fmtBytes(info.size) : ''}</div>
      </div>
      <span className="ofc-spacer"/>
      {state.url && <a className="ofc-btn" href={state.url} download={name}>⬇ Download</a>}
    </div>}

    {err && <div className="ofc-msg"><b>Could not save</b>{err}</div>}

    {state.phase === 'loading' && <div className="ofc-ro">
      <p className="ofc-note">Reading {name}…</p></div>}

    {editing && <DocxEditor docx={doc} onSave={onSave} saving={saving}
      dirty={dirty} setDirty={setDirty} readOnly={readOnly}
      kind={(LABELS[ext] || '.' + ext) + (info.size ? ' · ' + fmtBytes(info.size) : '')}/>}

    {state.phase === 'ok' && !editing && <div className="ofc-ro"><div className="ofc-ro-in">
      <p className="ofc-note">{summary} · read-only — {doc.type === 'xlsx' ? 'spreadsheet' : 'presentation'}
        {' '}editing isn’t supported. The file is untouched; open it in Office to edit.</p>
      {doc.type === 'xlsx' ? <XlsxView doc={doc}/> : <PptxView doc={doc}/>}
    </div></div>}

    {state.phase === 'legacy' && <div className="ofc-msg">
      <b>Legacy Office format</b>
      <code>.{ext}</code> is the pre-2007 binary format, not the modern ZIP-based one,
      so it can’t be opened here. The file itself is stored untouched — download it
      above, or re-save it as <code>.{ext}x</code> in Office and import that.
    </div>}

    {state.phase === 'toobig' && <div className="ofc-msg">
      <b>Too large to open</b>
      This file is {fmtBytes(info.size)}, over the {fmtBytes(MAX_BYTES)} limit.
      It is stored untouched — download it to open it in Office.
    </div>}

    {state.phase === 'error' && <div className="ofc-msg">
      <b>Couldn’t read this document</b>
      {state.msg}
      {state.url ? ' The file itself is unchanged — download it above.' : ''}
    </div>}
  </div>;
}

/* Exported for testing. compilePlugin only ever takes the default export, so
   these extra names are invisible to the plugin host. */
export { unzip, rezip, readDocx, readXlsx, readPptx, docxToHtml, htmlToDocumentXml, buildDocx };

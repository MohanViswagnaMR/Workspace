/* =========================================================================
   pdfview.jsx — the app's own PDF viewer
   -------------------------------------------------------------------------
   pdf.js (Mozilla) decodes the file; everything on screen is ours: one bar
   (page, zoom, fit) over a continuous scroll of pages. Only pages near the
   viewport are drawn, and they are freed again when scrolled far away, so a
   500-page book costs no more than a 5-page one. Each page gets a selectable
   text layer. Read-only — nothing here writes to the file.
   ========================================================================= */
import React from 'react';
import * as pdfjs from 'pdfjs-dist';
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { ChevronUp, ChevronDown, Minus, Plus } from 'lucide-react';

pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;

const CSS_UNITS = 96 / 72;          // PDF points → CSS px at "100%"
const ZMIN = 0.25, ZMAX = 5;
const clamp = z => Math.min(ZMAX, Math.max(ZMIN, z));

function Page({ doc, num, scale, base, root }) {
  const ref = React.useRef();
  const [near, setNear] = React.useState(false);
  const [size, setSize] = React.useState(null);   // this page's own size at scale 1

  React.useEffect(() => {
    const io = new IntersectionObserver(([e]) => setNear(e.isIntersecting),
      { root: root.current, rootMargin: '900px 0px' });
    io.observe(ref.current);
    return () => io.disconnect();
  }, []);

  React.useEffect(() => {
    if (!near) return;
    const el = ref.current;
    let dead = false, task = null;
    (async () => {
      const page = await doc.getPage(num);
      if (dead) return;
      const vp = page.getViewport({ scale });
      const one = page.getViewport({ scale: 1 });
      setSize({ w: one.width, h: one.height });
      const dpr = window.devicePixelRatio || 1;
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(vp.width * dpr);
      canvas.height = Math.floor(vp.height * dpr);
      const text = document.createElement('div');
      text.className = 'textLayer';
      task = page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport: vp,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined });
      await task.promise;
      if (dead) return;
      el.replaceChildren(canvas, text);
      await new pdfjs.TextLayer({ textContentSource: await page.getTextContent(),
        container: text, viewport: vp }).render();
    })().catch(e => { if (!dead && e?.name !== 'RenderingCancelledException') console.warn('[pdf] page', num, e); });
    return () => {
      dead = true;
      task?.cancel();
      el.querySelectorAll('canvas').forEach(c => { c.width = c.height = 0; });   // free the bitmap now
      el.replaceChildren();
    };
  }, [near, scale]);

  const s = size || base;
  return <div ref={ref} className="pdf-page" data-page={num}
    style={{ width: Math.floor(s.w * scale), height: Math.floor(s.h * scale),
      '--total-scale-factor': scale, '--scale-factor': scale,
      '--scale-round-x': '1px', '--scale-round-y': '1px' }}/>;
}

export default function PdfView({ file, title }) {
  const root = React.useRef();
  const [s, setS] = React.useState(null);     // { doc, base } | { error }
  const [zoom, setZoom] = React.useState(1);  // 1 = 100%
  const [cur, setCur] = React.useState(1);
  const keep = React.useRef(null);            // scroll ratio to restore after a zoom
  const zoomRef = React.useRef(zoom);
  zoomRef.current = zoom;

  const fitZoom = base => clamp((root.current.clientWidth - 32) / (base.w * CSS_UNITS));

  React.useEffect(() => {
    let dead = false;
    let real = null;
    file.arrayBuffer().then(buf => {
      if (dead) return;
      real = pdfjs.getDocument({ data: buf });
      return real.promise.then(async doc => {
        const vp = (await doc.getPage(1)).getViewport({ scale: 1 });
        if (dead) return;
        const base = { w: vp.width, h: vp.height };
        setZoom(Math.min(fitZoom(base), 1.5));
        setS({ doc, base });
      });
    }).catch(e => {
      if (!dead) setS({ error: e?.name === 'PasswordException'
        ? 'This PDF is locked with a password, so it can’t be shown here.'
        : 'This PDF could not be read. The file may be damaged. (' + (e?.message || e) + ')' });
    });
    return () => { dead = true; real?.destroy(); };
  }, [file]);

  // keep the same place in the document when the zoom changes
  React.useLayoutEffect(() => {
    const el = root.current;
    if (el && keep.current !== null) { el.scrollTop = keep.current * el.scrollHeight; keep.current = null; }
  }, [zoom]);

  const zoomTo = z => {
    const el = root.current;
    keep.current = el.scrollHeight ? el.scrollTop / el.scrollHeight : 0;
    setZoom(clamp(z));
  };
  const onScroll = () => {
    const el = root.current, mid = el.scrollTop + el.clientHeight / 3;
    let n = 1;
    for (const p of el.children) { if (p.offsetTop > mid) break; n = +p.dataset.page; }
    setCur(n);
  };
  const go = n => root.current.querySelector(`[data-page="${n}"]`)?.scrollIntoView({ block: 'start' });
  // Ctrl/⌘ + wheel (and trackpad pinch) zooms the document, not the whole app
  React.useEffect(() => {
    const el = root.current;
    if (!el) return;
    const wheel = e => { if (e.ctrlKey || e.metaKey) { e.preventDefault(); zoomTo(zoomRef.current * (e.deltaY < 0 ? 1.1 : 1 / 1.1)); } };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [s]);
  if (s?.error) return <p style={{ margin: 'auto', maxWidth: 420, textAlign: 'center' }}>{s.error}</p>;
  const n = s?.doc.numPages || 0;
  const B = ({ label, onClick, disabled, children }) =>
    <button type="button" className="pdf-b" title={label} aria-label={label} onClick={onClick} disabled={disabled}>{children}</button>;

  return <div className="pdf">
    <div className="pdf-bar">
      <B label="Previous page" onClick={() => go(cur - 1)} disabled={cur <= 1}><ChevronUp size={16}/></B>
      <span className="pdf-n">{s ? cur + ' / ' + n : '…'}</span>
      <B label="Next page" onClick={() => go(cur + 1)} disabled={cur >= n}><ChevronDown size={16}/></B>
      <span className="pdf-sep"/>
      <B label="Zoom out" onClick={() => zoomTo(zoom / 1.2)} disabled={zoom <= ZMIN}><Minus size={16}/></B>
      <span className="pdf-n">{Math.round(zoom * 100)}%</span>
      <B label="Zoom in" onClick={() => zoomTo(zoom * 1.2)} disabled={zoom >= ZMAX}><Plus size={16}/></B>
      <button type="button" className="pdf-b pdf-fit" disabled={!s} onClick={() => zoomTo(fitZoom(s.base))}>Fit width</button>
    </div>
    <div className="pdf-pages" ref={root} onScroll={onScroll} tabIndex={0} aria-label={title}>
      {s ? Array.from({ length: n }, (_, i) =>
          <Page key={i} doc={s.doc} num={i + 1} scale={zoom * CSS_UNITS} base={s.base} root={root}/>)
        : <p style={{ margin: 'auto', opacity: .6 }}>Opening {title}…</p>}
    </div>
  </div>;
}

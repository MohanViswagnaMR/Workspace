/* =========================================================================
   fileview.jsx — read-only view of a binary file in a plain folder
   -------------------------------------------------------------------------
   The browser's own viewers do the work for images, video and audio. The
   file is handed over as a blob URL straight from disk — its bytes are never
   copied into the store, and nothing here can write.

   Anything else gets the UNSUPPORTED screen: it says the file can't be shown,
   why, and offers to show its start as plain text.

   PDFs open in the app's own viewer (pdfview.jsx). HTML pages go in a
   SANDBOXED <iframe>: without the
   sandbox a blob URL shares the app's origin, so a page's scripts could reach
   the app's storage and folder access. Sandboxed, the page runs its own
   scripts in an isolated origin and can touch nothing here.
   ========================================================================= */
import React from 'react';

const PdfView = React.lazy(() => import('./pdfview.jsx'));   // pdf.js loads only when a PDF is opened
const TEXT_PEEK = 256 * 1024;   // "Show as text" reads at most this much
const fmtBytes = b => {
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0, n = b || 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return n.toFixed(i > 0 ? 1 : 0) + ' ' + u[i];
};
const fill = { flex: 1, minHeight: 0, width: '100%', border: 0 };
const fit = { maxWidth: '100%', maxHeight: '100%', margin: 'auto', objectFit: 'contain' };

/* A web page, rendered. `sandbox` without allow-same-origin is the safety
   boundary (see the header); scripts and links inside the page still work. */
const SANDBOX = 'allow-scripts allow-popups allow-forms allow-modals';
export function HtmlPreview({ html, title }) {
  return <div className="scroll page-scroll" style={{ overflow: 'hidden', padding: 0 }}>
    <iframe title={title} sandbox={SANDBOX} srcDoc={html} style={{ ...fill, background: '#fff' }}/>
  </div>;
}
export const isHtml = ext => ext === 'html' || ext === 'htm';

/* Why this file has no viewer — plain words, shown on the unsupported screen. */
export function unsupportedReason(ext, type, size) {
  if (type.startsWith('text/'))
    return size > 1024 * 1024
      ? `It is ${fmtBytes(size)}. Text files over 1 MB are not loaded for editing, to keep the app fast.`
      : 'It could not be read as text.';
  return ext
    ? `Workspace has no viewer for .${ext} files.`
    : 'This file has no extension, so Workspace cannot tell what kind of file it is.';
}

function Unsupported({ node, file }) {
  const [text, setText] = React.useState(null);
  const show = async () => {
    const t = await file.slice(0, TEXT_PEEK).text();
    setText(t + (file.size > TEXT_PEEK ? `\n\n… only the first ${fmtBytes(TEXT_PEEK)} of ${fmtBytes(file.size)} is shown.` : ''));
  };
  if (text !== null) return <pre className="unsup-text">{text}</pre>;
  return <div className="unsup" role="status">
    <div className="unsup-tag">Not supported</div>
    <div className="unsup-t">{node.title} can’t be shown</div>
    <p className="unsup-why">{unsupportedReason(node.ext || '', file.type || '', file.size)}</p>
    <p className="unsup-meta">{fmtBytes(file.size)}{file.type ? ' · ' + file.type : ''} · the file itself is untouched</p>
    <button type="button" className="btn" onClick={show}>Show as text</button>
  </div>;
}

export default function FileView({ node, getFile }) {
  const [s, setS] = React.useState(null);   // { url, type, file } | { error }

  React.useEffect(() => {
    let alive = true, url = null;
    setS(null);
    getFile().then(f => {
      if (!alive) return;
      url = URL.createObjectURL(f);
      setS({ url, type: f.type || '', file: f });
    }, e => { if (alive) setS({ error: String(e?.message || e) }); });
    return () => { alive = false; if (url) URL.revokeObjectURL(url); };
  }, [node.id]);

  const t = s?.type || '';
  const body = !s ? <p style={{ margin: 'auto', opacity: .6 }}>Opening {node.title}…</p>
    : s.error ? <p style={{ margin: 'auto' }}>Could not open this file — {s.error}</p>
    : t === 'application/pdf' ? <React.Suspense fallback={null}><PdfView file={s.file} title={node.title}/></React.Suspense>
    : t === 'text/html' || isHtml(node.ext) ? <iframe title={node.title} sandbox={SANDBOX} src={s.url}
        style={{ ...fill, background: '#fff' }}/>
    : t.startsWith('image/') ? <img alt={node.title} src={s.url} style={fit}/>
    : t.startsWith('video/') ? <video controls src={s.url} style={fit}/>
    : t.startsWith('audio/') ? <audio controls src={s.url} style={{ margin: 'auto' }}/>
    : <Unsupported node={node} file={s.file}/>;

  return <div className="scroll page-scroll" style={{ overflow: 'hidden', padding: t === 'application/pdf' || t === 'text/html' || isHtml(node.ext) ? 0 : 16 }}>
    {body}
  </div>;
}

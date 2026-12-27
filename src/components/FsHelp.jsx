/* =========================================================================
   FsHelp.jsx — "why can't I open files here?" help card
   -------------------------------------------------------------------------
   Shown wherever local folders/files are unavailable. Two outcomes, never a
   bare "not supported":
     - fixable     → numbered steps to fix it (Brave's flag, an insecure
                     address, running inside another page)
     - unsupported → says so plainly, with the reason and what to use instead
   The diagnosis itself is localFSProblem() in storage/localfs.js.
   ========================================================================= */
import React from 'react';
import { localFSProblem } from '../storage/localfs.js';

export default function FsHelp() {
  const p = localFSProblem();
  const [copied, setCopied] = React.useState(false);
  if (!p) return null;
  const copy = () => navigator.clipboard?.writeText(p.copy).then(() => setCopied(true), () => {});
  return <div className={'fsh ' + (p.fixable ? 'fix' : 'no')} role="status">
    <div className="fsh-tag">{p.fixable ? 'Needs one setting' : 'Not supported'}</div>
    <div className="fsh-t">{p.title}</div>
    <p className="fsh-why">{p.reason}</p>
    {p.steps && <ol className="fsh-steps">
      {p.steps.map((s, i) => {
        // the settings address inside a step is clickable: a click copies it.
        // It cannot be a real link — browsers block pages from opening their
        // own settings addresses, so a link would land on a blank page.
        const [before, after] = p.copy ? s.split(p.copy) : [s];
        return <li key={i}>{before}
          {after !== undefined && <button type="button" className="fsh-url" onClick={copy}
            title="Click to copy, then paste it in a new tab">{p.copy}</button>}
          {after !== undefined && <span className="fsh-copied" aria-live="polite">
            {copied ? ' Copied — now paste it in a new tab' : ''}</span>}
          {after}</li>;
      })}
    </ol>}
    <div className="fsh-acts">
      {p.fixable && <button type="button" className="fsh-btn" onClick={() => location.reload()}>
        I’ve done it — check again</button>}
    </div>
  </div>;
}

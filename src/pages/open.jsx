/* =========================================================================
   open.jsx — the start screen: Open folder · Open file · Recent
   -------------------------------------------------------------------------
   Shown whenever nothing is open. No landing page and no wizard: the two
   things you can do are the two big buttons, and everything opened before
   is one click away underneath. Styles: the "Start screen" block at the end
   of styles.css (.op-*).
   ========================================================================= */
import React from 'react';
import { Ic } from '../components/ui/icons.jsx';
import FsHelp from '../components/FsHelp.jsx';

const rise = ms => ({ animationDelay: ms + 'ms' });

export default function OpenPage({ list, busy, error, canLocal, onOpenFolder, onOpenFile,
  onOpen, onRemove, onDrive, theme, onToggleTheme, motion, onToggleMotion }) {
  // newest first; Drive entries carry no timestamp and sink to the end
  const recent = [...(list || [])].sort((a, b) => (b.at || 0) - (a.at || 0));
  const [tab, setTab] = React.useState('all');   // all | files | folders

  return <div className="op">
    <div className="home-aurora" aria-hidden="true">
      <span className="orb o1"/><span className="orb o2"/><span className="orb o3"/><span className="orb o4"/>
    </div>

    <main className="op-in">
      <div className="op-brand op-rise" style={rise(0)}>
        <span className="op-logo">◧</span> Workspace
        <span className="op-ver">v{__APP_VERSION__}</span>
      </div>

      <h1 className="op-rise" style={rise(60)}>Open <span className="grad">anything.</span></h1>
      <p className="op-sub op-rise" style={rise(120)}>
        Any folder, any file — drop it anywhere on this window, or pick it below. Read it or edit it, right where it lives on your computer.
      </p>

      <div className="op-actions op-rise" style={rise(180)}>
        <button type="button" className="op-card primary" disabled={!canLocal || busy} onClick={onOpenFolder}>
          <span className="op-card-ic"><Ic n="folder" style={{ width: 22, height: 22 }}/></span>
          <span className="op-card-t">Open folder</span>
          <span className="op-card-s">Everything inside, in one place</span>
        </button>
        <button type="button" className="op-card" disabled={!canLocal || busy} onClick={onOpenFile}>
          <span className="op-card-ic"><Ic n="doc" style={{ width: 22, height: 22 }}/></span>
          <span className="op-card-t">Open file</span>
          <span className="op-card-s">Just one file, nothing else</span>
        </button>
      </div>

      {!canLocal && <div className="op-rise" style={rise(220)}><FsHelp/></div>}
      {error && <p className="op-note error" role="alert">{error}</p>}

      {recent.length > 0 && <section className="op-rise" style={rise(240)}>
        <div className="op-tabs" role="tablist" aria-label="Recent">
          {[['all', 'All'], ['files', 'Files'], ['folders', 'Folders']].map(([k, label]) =>
            <button type="button" key={k} role="tab" aria-selected={tab === k}
              className={'op-pill' + (tab === k ? ' on' : '')} onClick={() => setTab(k)}>{label}</button>)}
        </div>
        {/* two sections: folders (Drive workspaces count as folders), then files */}
        {[['folders', 'Recent folders', recent.filter(e => !e.file)],
          ['files', 'Recent files', recent.filter(e => e.file)]]
          .filter(([k]) => tab === 'all' || tab === k).map(([k, title, rows]) => <React.Fragment key={k}>
          <h2 className="op-h2">{title}</h2>
          {rows.length === 0 ? <p className="op-note">Nothing here yet.</p> :
          <div className="op-list">
            {rows.map(e => {
              const kind = e.type === 'gdrive' ? 'Google Drive' : e.file ? 'File' : 'Folder';
              const icon = e.type === 'gdrive' ? 'cloud' : e.file ? 'doc' : 'folder';
              return <div className="op-row" key={e.id}>
                <button type="button" className="op-row-main" disabled={busy} onClick={() => onOpen(e)}>
                  <span className="op-row-ic"><Ic n={icon} style={{ width: 17, height: 17 }}/></span>
                  <span className="op-row-name">{e.name}</span>
                  <span className="op-row-kind">{kind}{e.type === 'local' && e.accessible === false ? ' · click to allow access' : ''}</span>
                </button>
                <button type="button" className="op-row-x" disabled={busy} onClick={() => onRemove(e)}
                  title="Remove from this list (nothing on disk is deleted)"
                  aria-label={`Remove ${e.name} from the recent list`}>
                  <Ic n="x" style={{ width: 14, height: 14 }}/></button>
              </div>;
            })}
          </div>}
        </React.Fragment>)}
      </section>}

      <footer className="op-foot op-rise" style={rise(300)}>
        <button type="button" className="op-pill" disabled={busy} onClick={onDrive}>
          <Ic n="cloud" style={{ width: 14, height: 14 }}/> Google Drive</button>
        <a className="op-pill" href="https://github.com/MohanViswagnaMR/Workspace#readme"
          target="_blank" rel="noopener noreferrer">Docs</a>
        <span className="op-foot-gap"/>
        <button type="button" className="op-pill" role="switch" aria-checked={motion} onClick={onToggleMotion}>
          Motion {motion ? 'on' : 'off'}</button>
        <button type="button" className="op-pill" onClick={onToggleTheme}>
          {theme === 'dark' ? 'Light' : 'Dark'}</button>
      </footer>
    </main>
  </div>;
}

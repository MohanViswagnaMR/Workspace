/* =========================================================================
   start.jsx — the start page (HomeScreen) & the connect panel
   -------------------------------------------------------------------------
   HomeScreen is shown when no workspace is connected: known workspaces,
   the Drive cloud toggle and the ConnectPanel (create/open local & Drive
   workspaces + the Workspace/Developer mode pill). ConnectPanel is also
   reused by workspace.jsx's CreateWorkspaceModal ("Keep this workspace").
   ========================================================================= */
import FsHelp from '../components/FsHelp.jsx';
import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { cx, Ic } from '../views/smart.jsx';
import { isLocalFSSupported } from '../storage/localfs.js';
import { GDRIVE } from '../storage/cloudstorage.js';
import { SiteNavbar, SiteFooter } from '../components/Navbar.jsx';
import Button, { TileButton } from '../components/ui/button.jsx';
import { ACCENT_COLORS } from '../services/theme.js';

/* Optional starter pages offered by the create wizard. Raw block templates —
   ids are assigned by the creation handler (workspace.jsx) via nid(). */
export const STARTER_PAGES=[
  {id:'getting-started',icon:'📓',title:'Getting Started',desc:'Blocks, the slash menu and first steps',
    blocks:[
      {type:'callout',emoji:'💡',html:'Type <strong>/</strong> anywhere to insert a block — headings, to-dos, tables, images and more.'},
      {type:'todo',html:'Create your first page',checked:false},
      {type:'todo',html:'Drag blocks by their left handle',checked:false},
      {type:'text',html:'Everything you write is saved as plain Markdown files — open the workspace folder in any editor.'}]},
  {id:'tasks',icon:'✅',title:'Tasks',desc:'A simple to-do list to start the day',
    blocks:[
      {type:'todo',html:'Plan the week',checked:false},
      {type:'todo',html:'Reply to open messages',checked:false},
      {type:'todo',html:'Take a break',checked:false}]},
  {id:'meeting-notes',icon:'📝',title:'Meeting Notes',desc:'Agenda + notes structure',
    blocks:[
      {type:'h2',html:'Agenda'},
      {type:'bullet',html:'Topic one'},
      {type:'bullet',html:'Topic two'},
      {type:'divider'},
      {type:'h2',html:'Notes'},
      {type:'text',html:''}]},
  {id:'reading-list',icon:'📚',title:'Reading List',desc:'Links & books to get back to',
    blocks:[
      {type:'bullet',html:'A book worth reading'},
      {type:'bullet',html:'An article to finish'}]},
];

/* The connect panel: two identical system TileButtons — "Create workspace"
   and "Connect" — each opening a POPUP wizard (house .overlay/.modal chrome).
   The create wizard walks labeled, numbered stages; conditional stages (layout,
   theme) only exist when their handlers are passed, so the in-app
   CreateWorkspaceModal gets a shorter wizard automatically. The layout stage
   drives devMode under the hood: Code = Developer mode + opens in the Code
   layout; Home = normal mode (which also resets the layout to home). */
export function ConnectPanel({onLocalNew,onLocalExisting,onOpenFile,onDriveNew,onDriveExisting,busy,error,devMode,onDevMode,theme,onToggleTheme,accent,onAccent}){
  const localOK=isLocalFSSupported();
  const [flow,setFlow]=useState(null);   // null | 'create' | 'connect'
  const [step,setStep]=useState(0);
  const [name,setName]=useState('');
  const [desc,setDesc]=useState('');
  const [selPages,setSelPages]=useState({});      // starter page id → true
  const named=!!name.trim();
  const STAGES=[
    {key:'name',label:'Name',icon:'✏️',title:'Name your workspace',sub:'Pick something short — you can rename it any time.'},
    ...(onDevMode?[{key:'layout',label:'Layout',icon:'🖥️',title:'Pick a layout',sub:'How the app looks — your pages are the same files either way. Switch anytime.'}]:[]),
    ...(onToggleTheme?[{key:'theme',label:'Theme',icon:'🎨',title:'Make it yours',sub:'Colors apply live — change them any time in Settings.'}]:[]),
    {key:'pages',label:'Pages',icon:'📄',title:'Starter pages',sub:'A few pages to begin with, or none for a blank slate.'},
    {key:'where',label:'Storage',icon:'📦',title:'Where should it live?',sub:'Your pages are plain Markdown files either way.'},
  ];
  const last=step===STAGES.length-1;
  const stage=STAGES[step];
  const close=()=>{setFlow(null);setStep(0);};
  const back=()=>step>0?setStep(step-1):close();
  const next=()=>!last&&setStep(step+1);
  /* what the storage tiles hand to the create callbacks */
  const opts=()=>({
    pages:STARTER_PAGES.filter(p=>selPages[p.id])
      .map(p=>({title:p.title,icon:p.icon,blocks:p.blocks})),
  });
  /* Escape closes the popup */
  useEffect(()=>{
    if(!flow) return;
    const h=e=>{ if(e.key==='Escape') close(); };
    window.addEventListener('keydown',h);
    return ()=>window.removeEventListener('keydown',h);
  },[flow]);

  const storageTiles=<div className="cb-tiles">
    <TileButton className="local" icon="💻" title={flow==='connect'?'Open a folder':'Local folder'}
      sub={flow==='connect'?'Any folder on this computer':'Saved on this computer'}
      disabled={!localOK||busy||(flow==='create'&&!named)}
      onClick={()=>flow==='connect'?onLocalExisting():onLocalNew(name.trim(),desc.trim(),opts())}/>
    <TileButton className="drive" icon="📁" title={flow==='connect'?'Open from Drive':'Google Drive'}
      sub={flow==='connect'?'A workspace in your Google Drive':'Synced across devices'}
      disabled={busy||(flow==='create'&&!named)}
      onClick={()=>flow==='connect'?onDriveExisting():onDriveNew(name.trim(),desc.trim(),opts())}/>
    {flow==='connect'&&onOpenFile&&
      <TileButton className="local" icon="📄" title="Open a file"
        sub="Just one file — no folder needed" disabled={!localOK||busy} onClick={onOpenFile}/>}
  </div>;

  return <div className="connect">
    <div className="connect-block">
      <div className="cb-launch">
        <TileButton className="launch accent" icon="＋" title="Create workspace"
          sub="Start fresh — a guided setup in a few steps" disabled={busy}
          onClick={()=>{setFlow('create');setStep(0);}}/>
        <TileButton className="launch accent" icon={<Ic n="link" style={{width:20,height:20}}/>}
          title="Connect" sub="Open any folder on this computer, or a Drive workspace"
          disabled={busy} onClick={()=>setFlow('connect')}/>
      </div>
    </div>
    {error&&<div className="connect-error">{error}</div>}
    {busy&&!flow&&<div className="connect-busy"><span className="spin"/> Working…</div>}

    {/* PORTALED to <body>: ancestors here carry transforms/backdrop-filters
        (home-rise animation, glass cards) which would hijack position:fixed
        and push the popup off-screen. Body-level = true viewport overlay. */}
    {flow&&createPortal(<div className="overlay wz-overlay" onClick={close}>
      <div className="modal wizard" onClick={e=>e.stopPropagation()}>
        <div className="modal-h">
          <h3>{flow==='create'?'Create a workspace':'Connect a workspace'}</h3>
          <div className="x" onClick={close}><Ic n="x" style={{width:15,height:15}}/></div>
        </div>

        {flow==='connect'
          ? <div className="wz-body">
              <div className="wz-stage-head">
                <span className="wz-stage-ic">🔗</span>
                <div>
                  <div className="wz-stage-t">Open a folder</div>
                  <div className="wz-stage-s">Pick any folder — its files open as they are, nothing is moved or converted.</div>
                </div>
              </div>
              {storageTiles}
              {!localOK&&<FsHelp/>}
              {error&&<div className="connect-error">{error}</div>}
              {busy&&<div className="connect-busy"><span className="spin"/> Working…</div>}
            </div>
          : <>
            {/* numbered stepper with connectors — checkmarks for done steps */}
            <div className="wz-steps" aria-label={`Step ${step+1} of ${STAGES.length}`}>
              {STAGES.map((s,i)=><React.Fragment key={s.key}>
                {i>0&&<span className={cx('wz-line',i<=step&&'done')}/>}
                <span className={cx('wz-step',i===step&&'on',i<step&&'done')}
                  title={s.label} onClick={()=>i<step&&setStep(i)}>
                  <span className="wz-step-n">{i<step?<Ic n="check" style={{width:11,height:11}}/>:i+1}</span>
                  <span className="wz-step-l">{s.label}</span>
                </span>
              </React.Fragment>)}
            </div>

            <div className="wz-body">
              <div className="wz-stage-head">
                <span className="wz-stage-ic">{stage.icon}</span>
                <div>
                  <div className="wz-stage-t">{stage.key==='where'&&named
                    ?<>Where should “{name.trim()}” live?</>:stage.title}</div>
                  <div className="wz-stage-s">{stage.sub}</div>
                </div>
              </div>

              {stage.key==='name'&&<div className="cb-fields">
                <label className="cb-field">
                  <span className="cb-field-ic">◧</span>
                  <input className="cb-input" placeholder="Workspace name" value={name}
                    onChange={e=>setName(e.target.value)} autoFocus
                    onKeyDown={e=>{if(e.key==='Enter'&&named)next();}}/>
                </label>
                <label className="cb-field">
                  <span className="cb-field-ic">✎</span>
                  <input className="cb-input" placeholder="Description (optional)" value={desc}
                    onChange={e=>setDesc(e.target.value)}
                    onKeyDown={e=>{if(e.key==='Enter'&&named)next();}}/>
                </label>
              </div>}

              {stage.key==='layout'&&<div className="cb-mode">
                <div className="mode-pill" role="group" aria-label="App layout">
                  <button type="button" className={cx(!devMode&&'on')}
                    title="Home layout — the Notion-style workspace"
                    onClick={()=>onDevMode(false)}>🏠 Home</button>
                  <button type="button" className={cx(devMode&&'on')}
                    title="Code layout — VS Code-style: file explorer, tabs & a terminal (enables Developer mode)"
                    onClick={()=>onDevMode(true)}>
                    <span style={{fontFamily:'var(--mono)',fontWeight:700}}>&lt;/&gt;</span> Code
                  </button>
                </div>
                <div className="cb-mode-hint">{devMode
                  ?'Code — VS Code-style: file explorer, tabs & a terminal. The Home ⟷ Code switch stays in the sidebar.'
                  :'Home — the Notion-style notes, docs & databases workspace.'}</div>
              </div>}

              {stage.key==='theme'&&<div className="cb-theme">
                <div className="cb-theme-row">
                  <span className="cb-theme-lb">Appearance</span>
                  <button type="button" role="switch" aria-checked={theme==='dark'}
                    className={cx('theme-switch',theme==='dark'&&'on')} onClick={onToggleTheme}
                    title={theme==='dark'?'Switch to light mode':'Switch to dark mode'}>
                    <Ic n="sun" style={{width:13,height:13}}/>
                    <Ic n="moon" style={{width:13,height:13}}/>
                    <span className="theme-switch-knob"/>
                  </button>
                </div>
                <div className="cb-theme-row">
                  <span className="cb-theme-lb">Accent</span>
                  <span className="cb-swatches" role="group" aria-label="Accent color">
                    {ACCENT_COLORS.map(c=><button key={c.id} type="button"
                      className={cx('cb-swatch',accent===c.id&&'on')} title={c.label}
                      style={{background:theme==='dark'?c.dark:c.light}}
                      onClick={()=>onAccent(c.id)}/>)}
                  </span>
                </div>
              </div>}

              {stage.key==='pages'&&<div className="cb-checklist">
                {STARTER_PAGES.map(p=><label key={p.id} className="cb-checkrow">
                  <input type="checkbox" checked={!!selPages[p.id]}
                    onChange={e=>setSelPages(s=>({...s,[p.id]:e.target.checked}))}/>
                  <span className="cb-check-ic">{p.icon}</span>
                  <span className="cb-tile-tx">
                    <span className="cb-tile-t">{p.title}</span>
                    <span className="cb-tile-s">{p.desc}</span>
                  </span>
                </label>)}
              </div>}

              {stage.key==='where'&&<>
                {storageTiles}
                {!localOK&&<FsHelp/>}
                {error&&<div className="connect-error">{error}</div>}
                {busy&&<div className="connect-busy"><span className="spin"/> Working…</div>}
              </>}
            </div>

            <div className="wz-foot">
              <Button variant="ghost" onClick={back}>‹ Back</Button>
              <span className="wz-count">{step+1} / {STAGES.length}</span>
              {!last
                ? <Button disabled={!named||busy} onClick={next}>Next ›</Button>
                : <span style={{width:76}}/>}
            </div>
          </>}
      </div>
    </div>,document.body)}
  </div>;
}

/* =========================================================================
   homelayout.jsx — THE SHELL (the one and only app layout)
   -------------------------------------------------------------------------
   File tree on the left, open files as TABS across the top, the top bar
   (crumbs, Read / Edit, save state) and the file in the middle.
   The app shell around the editors, extracted from workspace.jsx:
   workspace switcher + sidebar tree, the topbar (crumbs, inline rename,
   storage badge), and the built-in full pages — Storage, Dashboard, Trash,
   Archive and Templates. The default-exported HomeLayout renders it all
   from flat props handed down by Workspace() (state, handlers and
   renderPageEditor) — nothing here imports workspace.jsx back, so the
   layout stays cycle-free.
   ========================================================================= */
import React, { useState, useEffect, useRef } from 'react';
import { Eye, HardDrive, Plus, Home } from 'lucide-react';
import {
  cx, fmtBytes, fmtShortcut,
  DASH_ID, TRASH_ID, ARCHIVE_ID, TEMPLATES_ID,
  Ic, NodeMark, FolderMark,
  Popup, FILE_ICON, fileAccentColor, ContextMenu, FilePreviewModal,
} from '../views/smart.jsx';
import { GDRIVE } from '../storage/cloudstorage.js';
import { isLocalFSSupported } from '../storage/localfs.js';
import { nodeDiskPath } from '../storage/markdown.js';
import SavePill from '../components/ui/savepill.jsx';

/* Shown when the browser lacks the File System Access API (Firefox/Zen/Safari). */
const LOCAL_FS_UNSUPPORTED_MSG =
  'Local folders require a Chromium browser (Chrome, Edge, or Brave). '+
  'In Firefox or Safari, use a Google Drive workspace instead.';

/* ---------------- Workspace Switcher popup ---------------- */
function WorkspaceSwitcher({workspaces,activeId,onSwitch,onCreate,onDelete,onReconnect,onClose,rect}){
  const localSupported=isLocalFSSupported();
  return <Popup rect={rect} onClose={onClose} width={300}>
    <div className="menu">
      <div className="menu-h">Switch to</div>
      {(workspaces||[]).map(ws=>{
        const isLocal=ws.type==='local';
        const isDemo=ws.type==='demo';
        const localUnavailable=isLocal&&!localSupported;
        const needsAccess=isLocal&&!localUnavailable&&ws.accessible===false;
        const avatarBg=isDemo?'linear-gradient(135deg,#f59e0b,#fbbf24)'
          :isLocal?'linear-gradient(135deg,#7c3aed,#a78bfa)':GDRIVE.gradient;
        const subtitle=isDemo?'🧪 Demo — not saved'
          :isLocal?'💻 Local folder':`${GDRIVE.emoji} Google Drive`;
        const avatarLabel=isDemo?'🧪':isLocal?'💻':GDRIVE.emoji;
        return <div key={ws.id} className={cx('mi',ws.id===activeId&&'hi')} style={{gap:0,paddingRight:6}}>
          <div style={{display:'flex',alignItems:'center',gap:8,flex:1,
            cursor:localUnavailable?'not-allowed':'pointer',minWidth:0,
            opacity:(needsAccess||localUnavailable)?.6:1}}
            onMouseDown={e=>{
              e.preventDefault();
              if(localUnavailable){ alert(LOCAL_FS_UNSUPPORTED_MSG); onClose(); return; }
              if(needsAccess){ onReconnect&&onReconnect(ws.id); onClose(); return; }
              if(ws.id!==activeId) onSwitch(ws.id);
              onClose();
            }}>
            <div className="mi-ic ws-ic" style={{background:avatarBg,color:'#fff',fontWeight:700,
              fontSize:16,border:'none',borderRadius:6,flexShrink:0}}>{avatarLabel}</div>
            <div className="mi-tx" style={{minWidth:0}}>{ws.name}
              <small style={{display:'flex',alignItems:'center',gap:4}}>
                {localUnavailable&&<span style={{color:'#d4894c'}}>💻 Local — needs Chrome / Edge</span>}
                {needsAccess&&<span style={{color:'#d44c47'}}>🔒 Needs access — click to reconnect</span>}
                {!needsAccess&&!localUnavailable&&subtitle}
              </small>
            </div>
            {ws.id===activeId&&<Ic n="check" style={{width:14,height:14,color:'var(--accent)',flexShrink:0}}/>}
          </div>
          {!isDemo&&<button className="icon-btn" style={{width:22,height:22,flexShrink:0,marginLeft:4}}
            title="Remove from this list (nothing is deleted)"
            onMouseDown={e=>{e.preventDefault();e.stopPropagation();onDelete(ws.id);onClose();}}>
            <Ic n="trash" style={{width:12,height:12,color:'#d44c47'}}/>
          </button>}
        </div>;
      })}
      <div className="menu-sep"/>
      <div className="mi" onMouseDown={e=>{e.preventDefault();onCreate();onClose();}}>
        <div className="mi-ic"><Ic n="plus" style={{width:15,height:15}}/></div>
        <div className="mi-tx">Create or connect…</div>
      </div>
    </div>
  </Popup>;
}

function TreeItem({node,childrenMap,depth,currentId,expanded,toggleExp,openPage,addChild,
  addFolder,trashNode,onDrop,setModal,duplicate,exportPage,renameNode,raw}){
  // in a plain folder a file is a real file on disk — only folders hold things
  const canHold=!raw||node.kind==='folder';
  const kids=childrenMap[node.id]||[];
  const hasKids=kids.length>0;
  const isFolder=node.kind==='folder';
  const isOpen=expanded[node.id];
  const [dragOver,setDragOver]=React.useState(false);
  const [ctxMenu,setCtxMenu]=React.useState(null);

  function openCtx(e){
    e.preventDefault();e.stopPropagation();
    setCtxMenu({x:e.clientX,y:e.clientY});
  }

  const hide=raw?'Hide (stays on disk)':'Move to Trash';
  const ctxItems=isFolder?[
    {header:'Folder'},
    ...(raw?[]:[{label:'Rename',action:()=>{
      const t=prompt('Rename',node.title||'');
      if(t!==null&&t.trim()!=='') renameNode&&renameNode(node.id,t.trim());
    }},
    {sep:true}]),
    {label:'New notes page inside',action:()=>{toggleExp(node.id,true);addChild(node.id);}},
    {label:'New Markdown file inside',action:()=>{toggleExp(node.id,true);addChild(node.id,'md');}},
    {label:'New folder inside',action:()=>addFolder&&addFolder(node.id)},
    {sep:true},
    {label:hide,action:()=>trashNode&&trashNode(node.id),danger:true},
  ]:[
    {header: node.kind==='database'?'Database':node.kind==='md'?'Markdown file'
      :node.kind==='plugin'?'Document':node.kind==='file'?'File':'Notes page'},
    {label:'Open',action:()=>openPage(node.id)},
    {label:'Rename',action:()=>{
      const t=prompt('Rename',node.title||'');
      if(t!==null&&t.trim()!=='') renameNode&&renameNode(node.id,t.trim());
    }},
    {sep:true},
    ...(canHold?[
      {label:'New notes page inside',action:()=>{toggleExp(node.id,true);addChild(node.id);}},
      {label:'New Markdown file inside',action:()=>{toggleExp(node.id,true);addChild(node.id,'md');}},
      {label:'New folder inside',action:()=>addFolder&&addFolder(node.id)},
    ]:[]),
    ...(node.lazy||node.binary?[]:[
      {label:'Duplicate',action:()=>duplicate&&duplicate(node.id)},
      {label:'Export as Markdown',action:()=>exportPage&&exportPage(node.id)},
    ]),
    {sep:true},
    {label:hide,action:()=>trashNode&&trashNode(node.id),danger:true},
  ];

  return <div>
    <div className={cx('tree-item',currentId===node.id&&'sel',dragOver&&'drop-target')}
      style={{paddingLeft:8+depth*16}}
      draggable
      onDragStart={e=>{e.dataTransfer.setData('node',node.id);e.stopPropagation();}}
      onDragOver={e=>{e.preventDefault();setDragOver(true);}}
      onDragLeave={()=>setDragOver(false)}
      onDrop={e=>{e.preventDefault();e.stopPropagation();setDragOver(false);
        const id=e.dataTransfer.getData('node'); if(id&&id!==node.id) onDrop(id,node.id);}}
      onClick={()=>isFolder?toggleExp(node.id):openPage(node.id)}
      onContextMenu={openCtx}>
      {(hasKids||isFolder)
        ? <span className={cx('twist',isOpen&&'open')}
            onClick={e=>{e.stopPropagation();toggleExp(node.id);}}>
            <Ic n="chevron"/></span>
        : <span className="twist blank"/>}
      <span className="tree-emoji">{isFolder?<FolderMark open={!!isOpen}/>:node.icon||(node.kind==='database'?'🗄️':<NodeMark node={node}/>)}</span>
      <span className="tree-label">{node.title||'Untitled'}</span>
      <span className="tree-actions">
        <button title="More options" onClick={openCtx}>
          <Ic n="dots"/></button>
        {canHold&&<button title="New notes page inside" onClick={e=>{e.stopPropagation();
          toggleExp(node.id,true);addChild(node.id);}}>
          <Ic n="plus"/></button>}
      </span>
    </div>
    {isOpen&&isFolder&&!hasKids&&
      <div className="tree-empty" style={{paddingLeft:30+depth*16}}>Empty folder</div>}
    {isOpen&&hasKids&&kids.map(k=>
      <TreeItem key={k.id} node={k} childrenMap={childrenMap} depth={depth+1} currentId={currentId}
        expanded={expanded} toggleExp={toggleExp} openPage={openPage}
        addChild={addChild} addFolder={addFolder} trashNode={trashNode} onDrop={onDrop}
        setModal={setModal} duplicate={duplicate} exportPage={exportPage} renameNode={renameNode} raw={raw}/>)}
    {ctxMenu&&<ContextMenu x={ctxMenu.x} y={ctxMenu.y} items={ctxItems} onClose={()=>setCtxMenu(null)}/>}
  </div>;
}

/* ---------------- Sidebar ---------------- */
function Sidebar({open,nodes,favorites,currentId,expanded,toggleExp,openPage,addChild,
  trashNode,archiveNode,onDrop,addTop,addFolder,setModal,workspaces,activeWorkspaceId,
  onSwitchWorkspace,onCreateWorkspace,onDeleteWorkspace,onReconnectLocal,
  toggleFav,duplicate,exportPage,renameNode,onGoHome,toggleSidebar,addNamedPage,
  layout,setLayout,devMode,projects,onAddProject,onRemoveProject}){
  // compact rail: hovering it opens the full sidebar OVER the page (no layout
  // shift); a short delay keeps a pass-through of the mouse from triggering it
  const [peek,setPeek]=useState(false);
  const peekT=useRef(null);
  // one O(n) pass instead of an O(n) filter per tree item — the sidebar
  // re-renders on every store change, so this is hot
  const childrenMap=React.useMemo(()=>{
    const m={};
    Object.values(nodes).forEach(n=>{
      if(!n||n.trashed||n.archived) return;
      const k=n.parentId||'';
      (m[k]||(m[k]=[])).push(n);
    });
    Object.values(m).forEach(a=>a.sort((x,y)=>(x.sort||0)-(y.sort||0)));
    return m;
  },[nodes]);
  const roots=childrenMap['']||[];
  // top-level pages grouped per project ('' = the main folder) — memoized for
  // the same reason childrenMap is: the sidebar re-renders on every store change
  const rootsByProject=React.useMemo(()=>{
    const m={};
    roots.forEach(n=>{const k=n.projectId||'';(m[k]||(m[k]=[])).push(n);});
    return m;
  },[roots]);
  const [wsPop,setWsPop]=React.useState(null);
  const activeWs=(workspaces||[]).find(w=>w.id===activeWorkspaceId)||{id:'',name:'Workspace',type:'local'};
  const wsSub=activeWs.type==='demo'?'Demo — not saved'
    :activeWs.type==='gdrive'?'Google Drive':activeWs.file?'File':'Folder';
  const navRow=(icon,label,onClick,kbd,active)=>
    <div className={cx('tree-item',active&&'sel')} onClick={onClick} title={label}>
      <span className="tree-emoji" style={{fontSize:14}}><Ic n={icon==='layout'?'template':icon==='edit'?'plus':icon==='close'?'x':icon}/></span>
      <span className="tree-label">{label}</span>
      {kbd&&<span style={{fontSize:11,color:'var(--text-3)'}}>{kbd}</span>}
    </div>;
  return <div className={cx('sidebar',!open&&!peek&&'closed',!open&&peek&&'sb-peek')}
    onMouseEnter={()=>{ if(!open) peekT.current=setTimeout(()=>setPeek(true),140); }}
    onMouseLeave={()=>{ clearTimeout(peekT.current); setPeek(false); }}>
    <div className="ws">
      <div className="ws-btn" onClick={e=>setWsPop(e.currentTarget.getBoundingClientRect())}
        title="Switch to another folder or file">
        <div className="ws-ava">{(activeWs.name||'W')[0].toUpperCase()}</div>
        <div className="ws-name">{activeWs.name}
          <small>{wsSub}</small>
        </div>
      </div>
      <button className="icon-btn sb-collapse" onClick={toggleSidebar}
        title={`${open?'Collapse':'Expand'} sidebar (${fmtShortcut('Ctrl/⌘ + \\')})`}
        aria-label={open?'Collapse sidebar':'Expand sidebar'} aria-expanded={!!open}>
        <Ic n="panel-left-close"/>
      </button>
      {wsPop&&<WorkspaceSwitcher rect={wsPop} workspaces={workspaces||[activeWs]}
        activeId={activeWorkspaceId} onSwitch={onSwitchWorkspace}
        onCreate={onCreateWorkspace} onDelete={onDeleteWorkspace}
        onReconnect={onReconnectLocal}
        onClose={()=>setWsPop(null)}/>}
    </div>
    <div className="nav">
      {navRow('home','Home',()=>openPage(DASH_ID),null,currentId===DASH_ID)}
      <button className="new-page-btn" onClick={()=>addNamedPage(null)}
        title={`New file — name it first: hello.py, notes.md, or a plain name for a notes page (${fmtShortcut('Alt + N')})`}>
        <span className="np-ic"><Ic n="plus"/></span>
        <span className="np-label">New file</span>
        <span className="np-kbd">{fmtShortcut('Alt + N')}</span>
      </button>
      {navRow('search','Search',()=>setModal({type:'search'}),fmtShortcut('Ctrl/⌘ + K'))}
    </div>
    <div className="nav-scroll">
      {/* Projects (multi-root). The MAIN folder is project #0 (its nodes carry
          no projectId); attached folders follow, each its own removable section.
          With no attached projects this collapses to the original single list. */}
      {(()=>{
        const projList=(projects&&projects.length)?projects:[{id:activeWs.id,name:activeWs.name,main:true}];
        const multi=projList.length>1;
        const section=(proj,i)=>{
          const isMain=i===0;
          const pid=isMain?undefined:proj.id;
          const secRoots=rootsByProject[isMain?'':proj.id]||[];
          return <React.Fragment key={proj.id||'main'}>
            <div className={cx('sec-title',!isMain&&'proj')}>
              <span title={proj.name}>{isMain?(multi?(proj.name||'Files'):'Files'):proj.name}</span>
              {proj.error&&<span className="proj-warn"
                title="Couldn’t open this folder — close and reopen to grant access">⚠</span>}
              {/* an error'd project's folder can't be written — a page added to
                  it would never be saved, so no add buttons there */}
              {!proj.error&&<>
                <button title="New folder" onClick={()=>addFolder(null,pid)}><Ic n="folder-plus"/></button>
                <button title="New file — the name decides the kind: hello.py, notes.md, or a plain name for a notes page"
                  onClick={()=>addNamedPage(null,pid)}><Ic n="plus"/></button>
              </>}
              {!isMain&&<button title="Remove this folder from the sidebar (its files are kept)"
                onClick={()=>onRemoveProject&&onRemoveProject(proj.id)}><Ic n="x"/></button>}
            </div>
            <div className="nav">
              {secRoots.map(n=>
                <TreeItem key={n.id} node={n} childrenMap={childrenMap} depth={0} currentId={currentId}
                  expanded={expanded} toggleExp={toggleExp} openPage={openPage}
                  addChild={addChild} addFolder={addFolder} trashNode={trashNode} onDrop={onDrop}
                  setModal={setModal} duplicate={duplicate} exportPage={exportPage} renameNode={renameNode}
                  raw={isMain?!!activeWs.raw:!!proj.raw}/>)}
              {secRoots.length===0&&<div className="tree-empty">Nothing here yet</div>}
            </div>
          </React.Fragment>;
        };
        return <>
          {projList.map(section)}
          {onAddProject&&activeWs.type==='local'&&<div className="tree-item add-project" onClick={onAddProject}
            title="Open another folder alongside this one">
            <span className="tree-emoji"><Ic n="folder-plus"/></span>
            <span className="tree-label">Add folder</span>
          </div>}
        </>;
      })()}

    </div>
    <div className="sidebar-foot">
      {/* Import + Trash buttons removed; Archive shows only while older archived files exist */}
      {Object.values(nodes).some(n=>n&&n.archived)&&<div className="foot-icons">
        <button className={cx(currentId===ARCHIVE_ID&&'on')} title="Archive" aria-label="Archive"
          onClick={()=>openPage(ARCHIVE_ID)}><Ic n="archive" style={{width:16,height:16}}/></button>
      </div>}
      {navRow('settings','Settings',()=>setModal({type:'settings'}))}
      {navRow('keyboard','Keyboard shortcuts',()=>setModal({type:'shortcuts'}),fmtShortcut('Ctrl/⌘ + /'))}
      <div className="tree-item ws-close" onClick={onGoHome}
        title="Close and go back to the start screen">
        <span className="tree-emoji" style={{fontSize:14}}><Ic n="log-out"/></span>
        <span className="tree-label">Close</span>
      </div>
    </div>
  </div>;
}

function StorageBadge({ws, onCreateWorkspace, onGoHome, saveState}) {
  const [pop, setPop] = useState(null);
  if (!ws) return null;
  const isLocal = ws.type === 'local';
  const isDemo = ws.type === 'demo';
  const label = isDemo ? 'Demo' : isLocal ? 'Local' : GDRIVE.shortName;
  const detail = isDemo ? 'Demo — nothing is saved' : isLocal ? 'Saved on this computer' : `Saved to ${GDRIVE.name}`;
  const BIcon = isDemo ? <span style={{fontSize:11,lineHeight:1}}>🧪</span>
    : isLocal ? <HardDrive size={12}/> : <span style={{fontSize:11,lineHeight:1}}>{GDRIVE.emoji}</span>;
  const where = isLocal ? 'your local folder' : GDRIVE.name;
  return <>
    <div className="storage-badge" onClick={e=>setPop(e.currentTarget.getBoundingClientRect())}
      title={`Storage: ${detail}`}>
      {BIcon}
      <span>{label}</span>
    </div>
    <SavePill state={saveState} where={where}/>
    {pop&&<Popup rect={pop} onClose={()=>setPop(null)} width={250}>
      <div style={{padding:'14px 16px 10px'}}>
        <div style={{fontSize:10,fontWeight:700,color:'var(--text-3)',textTransform:'uppercase',
          letterSpacing:'.06em',marginBottom:10}}>{isDemo?'Storage':'Saved to'}</div>
        <div style={{display:'flex',alignItems:'center',gap:12,marginBottom:12}}>
          <div style={{width:40,height:40,borderRadius:10,flexShrink:0,display:'flex',
            alignItems:'center',justifyContent:'center',fontSize:22,
            background: isDemo?'linear-gradient(135deg,#f59e0b,#fbbf24)'
              :isLocal?'linear-gradient(135deg,#7c3aed,#a78bfa)':GDRIVE.gradient}}>
            {isDemo?'🧪':isLocal?'💻':GDRIVE.emoji}
          </div>
          <div style={{minWidth:0}}>
            <div style={{fontWeight:600,fontSize:14,whiteSpace:'nowrap',overflow:'hidden',
              textOverflow:'ellipsis'}}>{detail}</div>
            <div style={{fontSize:11,color:'var(--text-3)',marginTop:2,whiteSpace:'nowrap',
              overflow:'hidden',textOverflow:'ellipsis'}}>{ws.name}</div>
          </div>
        </div>
        <div className="menu-sep"/>
        <div className="mi" style={{borderRadius:7,marginTop:4}}
          onMouseDown={e=>{e.preventDefault();setPop(null);onCreateWorkspace();}}>
          <div className="mi-ic"><Plus size={14}/></div>
          <div className="mi-tx">{isDemo?'Keep this…':'Create or connect…'}</div>
        </div>
        {onGoHome&&<div className="mi" style={{borderRadius:7}}
          onMouseDown={e=>{e.preventDefault();setPop(null);onGoHome();}}>
          <div className="mi-ic"><Home size={14}/></div>
          <div className="mi-tx">Close &amp; open something else</div>
        </div>}
      </div>
    </Popup>}
  </>;
}



/* The current page's FULL on-disk name for the topbar: "Title.md",
   "Title-(plugin-id).md", "name.py", "name-(handler).py". */
function crumbDiskName(n){
  if(!n) return 'Untitled';
  if(n.kind==='folder') return n.title||'Untitled';
  if(n.kind==='file'){
    const m=(n.title||'file.txt').match(/^(.*?)(\.[^.]+)?$/);
    return (m[1]||'file')+(n.plugin?'-('+n.plugin+')':'')+(m[2]||'');
  }
  if(n.kind==='plugin') return (n.title||'Untitled')+'-('+(n.plugin||'plugin')+').md';
  return (n.title||'Untitled')+'.md';
}
/* Fixed part shown after the rename input (files edit their whole name). */
const crumbSuffix=n=>!n?'':n.kind==='file'?''
  :n.kind==='plugin'?'-('+(n.plugin||'plugin')+').md'
  :n.kind==='folder'?'':'.md';

/* ---------------- Topbar ---------------- */
function Topbar({node,nodes,openPage,toggleSidebar,sidebarOpen,toggleFav,isFav,setModal,
  downloadPage,activeWorkspace,onGoHome,saveState,update,commitRename,
  pendingRename,pendingIsCreate,clearPendingRename,readMode,setReadMode}){
  const chain=[]; let c=node;
  while(c){ chain.unshift(c); c=c.parentId?nodes[c.parentId]:null; }
  const [dlMenu,setDlMenu]=useState(null);
  /* Inline rename: clicking the CURRENT page's name in the crumbs turns it
     into a text input with the name pre-selected. Enter/blur saves, Esc cancels.
     Newly created pages land here automatically (pendingRename); creation
     edits the FULL file name (extension decides the page kind). */
  const [renaming,setRenaming]=useState(false);
  const [fullEdit,setFullEdit]=useState(false);   // editing the whole name, no fixed suffix
  const [draft,setDraft]=useState('');
  const lastNodeId=useRef(null);
  const startRename=full=>{ if(!node) return;
    setDraft(node.title||''); setFullEdit(!!full); setRenaming(true); };
  useEffect(()=>{
    if(node&&pendingRename===node.id){
      startRename(node.kind==='file'||pendingIsCreate);
      clearPendingRename&&clearPendingRename();
    }
    // reset only when the PAGE changes — clearing pendingRename must not
    // cancel the rename it just started
    else if(lastNodeId.current!==(node?.id??null)) setRenaming(false);
    lastNodeId.current=node?.id??null;
  },[node?.id,pendingRename]);
  // On-disk location of the current page within the local workspace folder.
  // (a plain folder has no Space/ layout — the breadcrumb already is its path)
  const diskPath=activeWorkspace?.type==='local'&&!activeWorkspace.raw&&node
    ? `${activeWorkspace.name}/${nodeDiskPath({nodes},node.id)}` : null;
  return <div className="topbar file-bar">
    {!sidebarOpen&&<div className="tb-btn" title="Open sidebar" onClick={toggleSidebar}>
      <Ic n="menu" style={{width:17,height:17}}/></div>}
    <div className="crumbs">
      {chain.map((n,i)=>{
        const last=i===chain.length-1;
        return <React.Fragment key={n.id}>
          {i>0&&<span className="crumb-sep">/</span>}
          <div className={cx('crumb',last&&renaming&&'renaming')}
            title={last?'Rename':undefined}
            onClick={()=>{ if(last){ if(!renaming) startRename(n.kind==='file'); } else openPage(n.id); }}>
            <span>{n.kind==='folder'?<FolderMark open/>:n.icon||<NodeMark node={n}/>}</span>
            {last&&renaming
              ? <>
                  <input className="crumb-rename" value={draft}
                    placeholder={fullEdit&&node.kind!=='file'?'name · hello.py · notes.md':'Untitled'}
                    ref={el=>{ if(el&&!el.dataset.init){ el.dataset.init='1';
                      // next tick, so it wins over the page editor's autoFocus
                      setTimeout(()=>{ el.focus(); el.select(); },0); } }}
                    style={{width:Math.min(Math.max(draft.length+2,fullEdit?24:8),42)+'ch'}}
                    onChange={e=>setDraft(e.target.value)}
                    onClick={e=>e.stopPropagation()}
                    onKeyDown={e=>{
                      if(e.key==='Enter'){ e.preventDefault(); e.currentTarget.blur(); }
                      else if(e.key==='Escape'){ e.currentTarget.dataset.esc='1'; e.currentTarget.blur(); }
                    }}
                    onBlur={e=>{
                      setRenaming(false);
                      if(e.currentTarget.dataset.esc) return;
                      const t=e.currentTarget.value.trim();
                      if(t!==(node.title||''))
                        (commitRename||((nn,v)=>update(nn.id,{title:v})))(node,t);
                    }}/>
                  {!fullEdit&&crumbSuffix(node)&&<span className="crumb-suffix">{crumbSuffix(node)}</span>}
                </>
              : <span>{last?crumbDiskName(n):(n.title||'Untitled')}</span>}
          </div>
        </React.Fragment>;
      })}
    </div>
    {diskPath&&<div className="file-loc" title={"Location inside the folder:\n"+diskPath}
      onClick={()=>navigator.clipboard?.writeText(diskPath)}
      style={{display:'flex',alignItems:'center',gap:5,fontSize:11,color:'var(--text-3)',
        fontFamily:'ui-monospace,SFMono-Regular,Menlo,monospace',cursor:'copy',
        maxWidth:340,minWidth:0,marginLeft:6}}>
      <HardDrive size={12} style={{flexShrink:0}}/>
      <span style={{overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{diskPath}</span>
    </div>}
    <StorageBadge ws={activeWorkspace} onCreateWorkspace={()=>setModal({type:'create-workspace'})}
      onGoHome={onGoHome} saveState={saveState}/>
    <div className="topbar-actions">
      {setReadMode&&<div className={cx('seg',readMode&&'right')} role="group" aria-label="Write or preview">
        <button type="button" aria-pressed={!readMode} onClick={()=>setReadMode(false)}
          title="Write — edit this file"><Ic n="edit" style={{width:14,height:14}}/>Write</button>
        <button type="button" aria-pressed={!!readMode} onClick={()=>setReadMode(true)}
          title="Preview — read only, nothing can be changed"><Ic n="eye" style={{width:14,height:14}}/>Preview</button>
      </div>}
      {downloadPage&&<div className="tb-btn" title="Download a copy"
        onClick={e=>setDlMenu(e.currentTarget.getBoundingClientRect())}>
        <Ic n="download" style={{width:17,height:17}}/>
      </div>}
      {dlMenu&&(()=>{
        const hasSub=Object.values(nodes).some(n=>n.parentId===node.id&&!n.trashed&&!n.archived);
        const fmtRow=(fmt,icon,label,ext,withSub)=>
          <div className="mi" onMouseDown={e=>{e.preventDefault();downloadPage(node.id,fmt,withSub);setDlMenu(null);}}>
            <div className="mi-ic">{icon}</div>
            <div className="mi-tx">{label}<small style={{color:'var(--text-3)'}}>{ext}</small></div>
          </div>;
        return <Popup rect={dlMenu} onClose={()=>setDlMenu(null)} width={230}>
          <div className="menu">
            <div className="menu-h">This page only</div>
            {fmtRow('md','📝','Markdown','.md',false)}
            {fmtRow('txt','📄','Plain text','.txt',false)}
            {fmtRow('html','🌐','HTML','.html',false)}
            {hasSub&&<>
              <div className="menu-sep"/>
              <div className="menu-h">With all sub-pages</div>
              {fmtRow('md','📝','Markdown','.md',true)}
              {fmtRow('txt','📄','Plain text','.txt',true)}
              {fmtRow('html','🌐','HTML  + TOC','.html',true)}
            </>}
          </div>
        </Popup>;
      })()}
      <div className="tb-btn" title="History & more" onClick={()=>setModal({type:'page-menu'})}>
        <Ic n="dots" style={{width:17,height:17}}/></div>
    </div>
  </div>;
}

/* ---------------- Trash modal ---------------- */
/* Full-page list of trashed / archived pages (shared layout). */
function BinPage({emoji,title,subtitle,folder,rows,searchLabel,emptyText,onPrimary,primaryLabel,onDelete}){
  // folder: where the items are kept on disk — absent for a plain folder, where hiding moves nothing
  const [q,setQ]=React.useState('');
  const list=rows.filter(n=>(n.title||'').toLowerCase().includes(q.toLowerCase()));
  return <div className="binpage">
    <div className="binpage-head">
      <div className="binpage-title"><span className="binpage-em">{emoji}</span>{title}</div>
      <div className="binpage-sub">{subtitle}{folder&&<> Kept in the <code>{folder}/</code> folder.</>}</div>
    </div>
    <div className="binpage-tools">
      <div className="search-in"><Ic n="search"/>
        <input placeholder={searchLabel} value={q} onChange={e=>setQ(e.target.value)}/></div>
      <span className="binpage-count">{list.length} item{list.length!==1?'s':''}</span>
    </div>
    {list.length===0
      ? <div className="binpage-empty"><div className="bpe-em">{emoji}</div><b>{emptyText}</b></div>
      : <div className="binpage-list">
          {list.map(n=>
            <div key={n.id} className="bp-row">
              <span className="bp-em">{n.kind==='folder'?<FolderMark/>:n.icon||(n.kind==='database'?'🗄️':<NodeMark node={n}/>)}</span>
              <div className="bp-tx"><b>{n.title||'Untitled'}</b>
                <small>{n.kind==='database'?'Database':n.kind==='folder'?'Folder':'File'}</small></div>
              <button className="btn ghost" onClick={()=>onPrimary(n.id)}>{primaryLabel}</button>
              {onDelete&&<button className="btn ghost" style={{color:'#d44c47'}} onClick={()=>onDelete(n.id)}>Delete</button>}
            </div>)}
        </div>}
  </div>;
}

function TrashPage({nodes,restore,deleteForever,raw}){
  // a plain folder: "trash" only hides a file from the sidebar — it stays on
  // disk, so there is nothing to delete here, only things to show again
  if(raw) return <BinPage emoji="🗑️" title="Hidden files"
    subtitle="Files you hid from the sidebar. They are still on your disk, and come back when you reopen the folder."
    searchLabel="Search hidden files…" emptyText="Nothing is hidden"
    rows={Object.values(nodes).filter(n=>n.trashed)}
    primaryLabel="Show again" onPrimary={restore}/>;
  return <BinPage emoji="🗑️" title="Trash" folder="trash"
    subtitle="Deleted files you can restore or remove permanently."
    searchLabel="Search in Trash…" emptyText="Trash is empty"
    rows={Object.values(nodes).filter(n=>n.trashed)}
    primaryLabel="Restore" onPrimary={restore} onDelete={deleteForever}/>;
}

/* ---------------- Archive modal ---------------- */
function ArchivePage({nodes,unarchiveNode,deleteForever}){
  return <BinPage emoji="📦" title="Archive" folder="archive"
    subtitle="Archived files you can restore."
    searchLabel="Search in Archive…" emptyText="Archive is empty"
    rows={Object.values(nodes).filter(n=>n.archived&&!n.trashed)}
    primaryLabel="Restore" onPrimary={unarchiveNode} onDelete={deleteForever}/>;
}

/* ---------------- Templates modal ---------------- */
const TEMPLATE_CATS=[
  {id:'all',label:'All'},
  {id:'basics',label:'Basics'},
  {id:'personal',label:'Personal'},
  {id:'work',label:'Work'},
  {id:'learning',label:'Learning'},
  {id:'planning',label:'Planning'},
];

export const TEMPLATES=[
  /* ── Basics ─────────────────────────────────────── */
  {id:'blank',cat:'basics',icon:'📄',color:'#94a3b8',name:'Blank page',
    desc:'A clean slate — just start writing.',
    tags:['text'],
    blocks:[{type:'text',html:''}]},

  {id:'quick-note',cat:'basics',icon:'⚡',color:'#f59e0b',name:'Quick note',
    desc:'Jot down a thought before it disappears.',
    tags:['text'],
    blocks:[
      {type:'h1',html:'Untitled'},
      {type:'text',html:''},
    ]},

  {id:'todo',cat:'basics',icon:'✅',color:'#22c55e',name:'To-do list',
    desc:'A focused checklist to clear your head.',
    tags:['todo'],
    blocks:[
      {type:'h1',html:'To-do list'},
      {type:'todo',html:'',checked:false},
      {type:'todo',html:'',checked:false},
      {type:'todo',html:'',checked:false},
    ]},

  /* ── Personal ────────────────────────────────────── */
  {id:'daily-journal',cat:'personal',icon:'🌅',color:'#f97316',name:'Daily journal',
    desc:'Morning check-in, gratitude, highlights, and tomorrow\'s focus.',
    tags:['h3','bullet','todo'],
    blocks:[
      {type:'h1',html:'Daily Journal'},
      {type:'callout',html:'<strong>Date:</strong> &nbsp;&nbsp;&nbsp; <strong>Mood:</strong> 😊',emoji:'🗓️',color:'yellow'},
      {type:'h3',html:'Morning intention'},
      {type:'quote',html:'What do I want to achieve today?'},
      {type:'text',html:''},
      {type:'h3',html:'Grateful for'},
      {type:'bullet',html:''},
      {type:'bullet',html:''},
      {type:'bullet',html:''},
      {type:'h3',html:'Highlights of the day'},
      {type:'text',html:''},
      {type:'h3',html:'Tomorrow\'s focus'},
      {type:'todo',html:'',checked:false},
      {type:'todo',html:'',checked:false},
    ]},

  {id:'weekly-review',cat:'personal',icon:'📅',color:'#8b5cf6',name:'Weekly review',
    desc:'Reflect on the week, celebrate wins, and plan ahead.',
    tags:['h2','bullet','todo'],
    blocks:[
      {type:'h1',html:'Weekly Review'},
      {type:'callout',html:'Week of:&nbsp;',emoji:'📅',color:'purple'},
      {type:'h2',html:'✅ What went well'},
      {type:'bullet',html:''},
      {type:'bullet',html:''},
      {type:'h2',html:'🔄 What to improve'},
      {type:'bullet',html:''},
      {type:'bullet',html:''},
      {type:'h2',html:'🎯 Top 3 priorities for next week'},
      {type:'todo',html:'',checked:false},
      {type:'todo',html:'',checked:false},
      {type:'todo',html:'',checked:false},
      {type:'h2',html:'💡 Key insights'},
      {type:'text',html:''},
    ]},

  {id:'goal-tracker',cat:'personal',icon:'🎯',color:'#10b981',name:'Goal tracker',
    desc:'Define a goal, break it into milestones, track progress.',
    tags:['callout','todo','numbered'],
    blocks:[
      {type:'h1',html:'Goal Tracker'},
      {type:'callout',html:'<strong>Goal:</strong> ',emoji:'🎯',color:'green'},
      {type:'text',html:'<strong>Why it matters:</strong> '},
      {type:'text',html:'<strong>Deadline:</strong> '},
      {type:'divider',html:''},
      {type:'h2',html:'Milestones'},
      {type:'todo',html:'',checked:false},
      {type:'todo',html:'',checked:false},
      {type:'todo',html:'',checked:false},
      {type:'h2',html:'Action steps'},
      {type:'numbered',html:''},
      {type:'numbered',html:''},
      {type:'numbered',html:''},
      {type:'h2',html:'Progress notes'},
      {type:'text',html:''},
    ]},

  /* ── Work ────────────────────────────────────────── */
  {id:'meeting-notes',cat:'work',icon:'🤝',color:'#3b82f6',name:'Meeting notes',
    desc:'Agenda, discussion points, decisions, and action items.',
    tags:['h2','numbered','todo'],
    blocks:[
      {type:'h1',html:'Meeting Notes'},
      {type:'callout',html:'<strong>Date:</strong> &nbsp;&nbsp; <strong>Attendees:</strong> ',emoji:'🤝',color:'blue'},
      {type:'text',html:'<strong>Type:</strong> &nbsp;&nbsp;&nbsp; <strong>Duration:</strong> '},
      {type:'divider',html:''},
      {type:'h2',html:'Agenda'},
      {type:'numbered',html:''},
      {type:'numbered',html:''},
      {type:'h2',html:'Notes'},
      {type:'text',html:''},
      {type:'h2',html:'Decisions made'},
      {type:'bullet',html:''},
      {type:'h2',html:'Action items'},
      {type:'todo',html:'',checked:false},
      {type:'todo',html:'',checked:false},
      {type:'todo',html:'',checked:false},
      {type:'h2',html:'Next meeting'},
      {type:'text',html:''},
    ]},

  {id:'project-brief',cat:'work',icon:'🚀',color:'#6366f1',name:'Project brief',
    desc:'Overview, goals, scope, stakeholders, timeline, and risks.',
    tags:['h2','callout','bullet'],
    blocks:[
      {type:'h1',html:'Project Brief'},
      {type:'callout',html:'One-line summary of what this project is and why it matters.',emoji:'🚀',color:'purple'},
      {type:'h2',html:'Problem statement'},
      {type:'text',html:'What problem are we solving? Who does it affect?'},
      {type:'h2',html:'Goals & success metrics'},
      {type:'bullet',html:'Goal 1 — '},
      {type:'bullet',html:'Goal 2 — '},
      {type:'h2',html:'Scope'},
      {type:'callout',html:'<strong>In scope:</strong> ',emoji:'✅',color:'green'},
      {type:'callout',html:'<strong>Out of scope:</strong> ',emoji:'🚫',color:'red'},
      {type:'h2',html:'Stakeholders'},
      {type:'bullet',html:'<strong>Owner:</strong> '},
      {type:'bullet',html:'<strong>Team:</strong> '},
      {type:'h2',html:'Timeline'},
      {type:'text',html:'<strong>Start:</strong> &nbsp;&nbsp; <strong>Target launch:</strong> '},
      {type:'h2',html:'Risks & mitigations'},
      {type:'bullet',html:''},
    ]},

  {id:'one-on-one',cat:'work',icon:'💬',color:'#0ea5e9',name:'1:1 Notes',
    desc:'Check-in, agenda, talking points, feedback, and follow-ups.',
    tags:['h2','bullet','todo'],
    blocks:[
      {type:'h1',html:'1:1 Notes'},
      {type:'callout',html:'<strong>With:</strong> &nbsp;&nbsp;&nbsp; <strong>Date:</strong> ',emoji:'💬',color:'blue'},
      {type:'h2',html:'How are things?'},
      {type:'text',html:''},
      {type:'h2',html:'Their agenda'},
      {type:'bullet',html:''},
      {type:'h2',html:'My agenda'},
      {type:'bullet',html:''},
      {type:'h2',html:'Feedback & recognition'},
      {type:'text',html:''},
      {type:'h2',html:'Action items'},
      {type:'todo',html:'',checked:false},
      {type:'todo',html:'',checked:false},
    ]},

  {id:'sprint-plan',cat:'work',icon:'⚡',color:'#f43f5e',name:'Sprint planning',
    desc:'Sprint goal, committed stories, stretch items, and blockers.',
    tags:['callout','todo','bullet'],
    blocks:[
      {type:'h1',html:'Sprint Planning'},
      {type:'callout',html:'<strong>Sprint:</strong> &nbsp;&nbsp; <strong>Dates:</strong> &nbsp;&nbsp; <strong>Team:</strong> ',emoji:'⚡',color:'red'},
      {type:'h2',html:'Sprint goal'},
      {type:'quote',html:''},
      {type:'h2',html:'Committed items'},
      {type:'todo',html:'',checked:false},
      {type:'todo',html:'',checked:false},
      {type:'todo',html:'',checked:false},
      {type:'todo',html:'',checked:false},
      {type:'h2',html:'Stretch items'},
      {type:'todo',html:'',checked:false},
      {type:'h2',html:'Blockers & risks'},
      {type:'bullet',html:''},
      {type:'h2',html:'Definition of done'},
      {type:'bullet',html:''},
      {type:'bullet',html:''},
    ]},

  /* ── Learning ────────────────────────────────────── */
  {id:'study-notes',cat:'learning',icon:'📖',color:'#0891b2',name:'Study notes',
    desc:'Topic overview, key concepts, questions, and a summary.',
    tags:['h2','bullet','todo'],
    blocks:[
      {type:'h1',html:'Study Notes'},
      {type:'callout',html:'<strong>Subject:</strong> &nbsp;&nbsp; <strong>Date:</strong> ',emoji:'📖',color:'blue'},
      {type:'h2',html:'Overview'},
      {type:'text',html:''},
      {type:'h2',html:'Key concepts'},
      {type:'bullet',html:'<strong>Concept:</strong> '},
      {type:'bullet',html:'<strong>Concept:</strong> '},
      {type:'bullet',html:'<strong>Concept:</strong> '},
      {type:'h2',html:'My questions'},
      {type:'todo',html:'',checked:false},
      {type:'todo',html:'',checked:false},
      {type:'h2',html:'Summary in my own words'},
      {type:'quote',html:''},
      {type:'h2',html:'Further reading'},
      {type:'bullet',html:''},
    ]},

  {id:'book-notes',cat:'learning',icon:'📚',color:'#7c3aed',name:'Book notes',
    desc:'Capture key ideas, quotes, and actionable takeaways.',
    tags:['h2','quote','bullet'],
    blocks:[
      {type:'h1',html:'Book Notes'},
      {type:'callout',html:'<strong>Title:</strong> &nbsp;&nbsp; <strong>Author:</strong> &nbsp;&nbsp; <strong>Rating:</strong> ⭐⭐⭐⭐',emoji:'📚',color:'purple'},
      {type:'h2',html:'In one sentence'},
      {type:'quote',html:''},
      {type:'h2',html:'Key ideas'},
      {type:'bullet',html:''},
      {type:'bullet',html:''},
      {type:'bullet',html:''},
      {type:'h2',html:'Favourite quotes'},
      {type:'quote',html:''},
      {type:'h2',html:'How I\'ll apply this'},
      {type:'text',html:''},
      {type:'h2',html:'Action items'},
      {type:'todo',html:'',checked:false},
    ]},

  /* ── Planning ────────────────────────────────────── */
  {id:'travel-plan',cat:'planning',icon:'✈️',color:'#14b8a6',name:'Travel planning',
    desc:'Trip details, packing list, bookings, and day-by-day itinerary.',
    tags:['h2','todo','bullet'],
    blocks:[
      {type:'h1',html:'Travel Planning'},
      {type:'callout',html:'<strong>Destination:</strong> &nbsp;&nbsp; <strong>Dates:</strong> &nbsp;&nbsp; <strong>Budget:</strong> ',emoji:'✈️',color:'green'},
      {type:'h2',html:'Packing list'},
      {type:'todo',html:'Passport / ID',checked:false},
      {type:'todo',html:'Phone & charger',checked:false},
      {type:'todo',html:'',checked:false},
      {type:'h2',html:'Bookings'},
      {type:'bullet',html:'<strong>Flights:</strong> '},
      {type:'bullet',html:'<strong>Hotel:</strong> '},
      {type:'bullet',html:'<strong>Transport:</strong> '},
      {type:'h2',html:'Itinerary'},
      {type:'h3',html:'Day 1'},
      {type:'text',html:''},
      {type:'h3',html:'Day 2'},
      {type:'text',html:''},
      {type:'h2',html:'Notes & tips'},
      {type:'text',html:''},
    ]},
];

const TAG_COLORS={
  h1:'#6366f1',h2:'#8b5cf6',h3:'#a78bfa',
  text:'#64748b',bullet:'#0891b2',numbered:'#0ea5e9',
  todo:'#22c55e',callout:'#f59e0b',quote:'#f97316',
  divider:'#94a3b8',
};

function TemplatesPage({create}){
  const [cat,setCat]=useState('all');
  const filtered=cat==='all'?TEMPLATES:TEMPLATES.filter(t=>t.cat===cat);
  return <div className="binpage">
    <div className="binpage-head">
      <div className="binpage-title"><span className="binpage-em">🧩</span>Templates</div>
      <div className="binpage-sub">Start a new notes page from a ready-made template.</div>
    </div>

    {/* ── Category pills ── */}
    <div className="tpl-cats">
      {TEMPLATE_CATS.map(c=>(
        <button key={c.id} className={cx('tpl-cat',cat===c.id&&'sel')}
          onClick={()=>setCat(c.id)}>{c.label}</button>
      ))}
    </div>

    {/* ── Template grid ── */}
    <div className="tpl-page-grid">
      <div className="tpl-grid-new">
        {filtered.map(t=>(
          <div key={t.id} className="tpl-card-new" onClick={()=>create(t)}>
            <div className="tpl-card-hd" style={{'--tpl-col':t.color}}>
              <span className="tpl-card-em">{t.icon}</span>
            </div>
            <div className="tpl-card-bd">
              <div className="tpl-card-nm">{t.name}</div>
              <div className="tpl-card-ds">{t.desc}</div>
              {t.tags&&<div className="tpl-tags">
                {t.tags.map(tag=>(
                  <span key={tag} className="tpl-tag"
                    style={{'--tag-col':TAG_COLORS[tag]||'#94a3b8'}}>{tag}</span>
                ))}
              </div>}
            </div>
            <div className="tpl-card-use">Use template →</div>
          </div>
        ))}
      </div>
    </div>
  </div>;
}

/* ---------------- Dashboard ---------------- */
function Dashboard({nodes,favorites,openPage,addTop,setModal,activeWorkspace}){
  const allNodes=Object.values(nodes).filter(n=>!n.trashed&&!n.archived);
  const fileCount=allNodes.filter(n=>n.kind!=='folder').length;
  const folderCount=allNodes.filter(n=>n.kind==='folder').length;
  const privatePages=allNodes.filter(n=>n.parentId===null&&n.kind!=='folder')
    .sort((a,b)=>(a.sort||0)-(b.sort||0)).slice(0,6);
  const hour=new Date().getHours();
  const greeting=hour<12?'Good morning':hour<17?'Good afternoon':'Good evening';
  return <div className="dash-page">
    <div className="dash-hero">
      <div className="dash-greeting">{greeting}</div>
      <div className="dash-ws-name">{activeWorkspace?.name||'Home'}</div>
    </div>
    <div className="dash-stats">
      <div className="dash-stat"><span className="dash-stat-n">{fileCount}</span><span className="dash-stat-l">Files</span></div>
      <div className="dash-stat"><span className="dash-stat-n">{folderCount}</span><span className="dash-stat-l">Folders</span></div>
    </div>
    <div className="dash-actions">
      <button className="dash-action-btn" onClick={()=>addTop('private')}>
        <Ic n="plus" style={{width:18,height:18}}/><span>New file</span>
      </button>
      <button className="dash-action-btn" onClick={()=>setModal({type:'search'})}>
        <Ic n="search" style={{width:18,height:18}}/><span>Search</span>
      </button>
      <button className="dash-action-btn" onClick={()=>setModal({type:'settings'})}>
        <Ic n="settings" style={{width:18,height:18}}/><span>Settings</span>
      </button>
    </div>
    {privatePages.length>0&&<>
      <div className="dash-section-title">Files</div>
      <div className="dash-page-grid">
        {privatePages.map(n=><div key={n.id} className="dash-page-card" onClick={()=>openPage(n.id)}>
          <div className="dpc-cover" style={{background:n.cover||'var(--bg-2)'}}/>
          <div className="dpc-icon">{n.icon||<NodeMark node={n} size={22}/>}</div>
          <div className="dpc-title">{n.title||'Untitled'}</div>
          <div className="dpc-kind">{n.kind==='database'?'Database':n.kind==='md'?'Markdown':n.kind==='plugin'?'Document':n.kind==='file'?'File':'Notes page'}</div>
        </div>)}
      </div>
    </>}
  </div>;
}

/* ---------------- the assembled Home layout ---------------- */
/* Renders exactly the chrome workspace.jsx used to inline as AppLayout's
   children: the sidebar plus the main column (demo banner, built-in pages
   with their topbars, or the page topbar + editor). All state and handlers
   arrive as flat props from Workspace(). */
export default function HomeLayout({onRename,readMode,setReadMode,nodes,favorites,currentId,node,expanded,toggleExp,openPage,
  addChild,addTop,addFolder,addNamedPage,trashNode,archiveNode,moveNode,restore,deleteForever,
  unarchiveNode,duplicate,exportPage,renameNode,toggleFav,workspaces,activeWorkspaceId,
  activeWorkspace,switchWorkspace,deleteWorkspace,goHome,setModal,sidebarOpen,setSidebarOpen,
  layout,setLayout,devMode,pageBgUrl,saveState,scopedUploads,deleteUpload,uploadFile,
  downloadPage,updateNode,commitRename,pendingRename,pendingIsCreate,clearPendingRename,
  createFromTemplate,renderPageEditor,
  projects,onAddProject,onRemoveProject}){
  /* ---- tabs: every file you open stays one click away ---- */
  const [tabs,setTabs]=useState([]);
  const tabNode=currentId&&nodes[currentId]&&nodes[currentId].kind!=='folder'?nodes[currentId]:null;
  // the current file always has a tab; tabs of trashed/removed files drop
  useEffect(()=>{
    setTabs(t=>{
      const alive=t.filter(id=>nodes[id]&&!nodes[id].trashed&&!nodes[id].archived);
      const next=tabNode&&!alive.includes(tabNode.id)?[...alive,tabNode.id]:alive;
      return next.length===t.length&&next.every((id,i)=>id===t[i])?t:next;
    });
  },[tabNode?.id,nodes]);
  const closeTab=id=>{
    const left=tabs.filter(x=>x!==id);
    setTabs(left);
    // closing the open file moves to its neighbour, or Home when none is left
    if(id===currentId) openPage(left[Math.min(tabs.indexOf(id),left.length-1)]||DASH_ID);
  };
  const tabBar=tabs.length>0&&<div className="tabs" role="tablist" aria-label="Open files">
    {tabs.map(id=>{
      const n=nodes[id]; if(!n) return null;
      const on=id===currentId;
      const path=[]; for(let c=n;c;c=c.parentId?nodes[c.parentId]:null) path.unshift(c===n?crumbDiskName(c):(c.title||'Untitled'));
      return <div key={id} className={cx('tab',on&&'on')}
        onDoubleClick={()=>{ openPage(id); onRename&&onRename(id); }}
        onAuxClick={e=>{ if(e.button===1){ e.preventDefault(); closeTab(id); } }}>
        <button type="button" role="tab" aria-selected={on} className="tab-main"
          title={path.join(' / ')+' — double-click to rename'} onClick={()=>openPage(id)}>
          <span className="tab-ic">{n.icon||<NodeMark node={n}/>}</span>
          <span className="tab-name">{crumbDiskName(n)}</span>
        </button>
        <button type="button" className="tab-x" aria-label={`Close ${crumbDiskName(n)}`}
          onClick={()=>closeTab(id)}><Ic n="x" style={{width:12,height:12}}/></button>
      </div>;
    })}
  </div>;

  const isDashboard=currentId===DASH_ID;
  const isTrashPage=currentId===TRASH_ID;
  const isArchivePage=currentId===ARCHIVE_ID;
  const isTemplatesPage=currentId===TEMPLATES_ID;

  /* simple full-page topbar (Home / Storage / Trash / Archive) */
  const pageTopbar=(emoji,label)=>
    <div className="bar">{tabBar}<div className="topbar">
      {!sidebarOpen&&<div className="tb-btn" title="Open sidebar" onClick={()=>setSidebarOpen(o=>!o)}>
        <Ic n="menu" style={{width:17,height:17}}/></div>}
      <div className="crumbs"><div className="crumb"><span>{emoji}</span><span>{label}</span></div></div>
      <StorageBadge ws={activeWorkspace} onCreateWorkspace={()=>setModal({type:'create-workspace'})} onGoHome={goHome} saveState={saveState}/>
      <div className="topbar-actions"/>
    </div></div>;

  return <>
    <Sidebar open={sidebarOpen} nodes={nodes} favorites={favorites} currentId={currentId}
      expanded={expanded} toggleExp={toggleExp} openPage={openPage}
      addChild={addChild} trashNode={trashNode} archiveNode={archiveNode} onDrop={moveNode}
      addTop={addTop} addFolder={addFolder} setModal={setModal}
      workspaces={workspaces} activeWorkspaceId={activeWorkspaceId}
      onSwitchWorkspace={switchWorkspace}
      onCreateWorkspace={()=>setModal({type:'create-workspace'})}
      onDeleteWorkspace={deleteWorkspace}
      onReconnectLocal={switchWorkspace}
      toggleFav={toggleFav} duplicate={duplicate} exportPage={exportPage}
      renameNode={renameNode} onGoHome={goHome}
      toggleSidebar={()=>setSidebarOpen(o=>!o)}
      addNamedPage={addNamedPage} layout={layout} setLayout={setLayout} devMode={devMode}
      projects={projects} onAddProject={onAddProject} onRemoveProject={onRemoveProject}/>

    <div className={cx('main',pageBgUrl&&'has-page-bg')}
      style={pageBgUrl?{'--page-bg':`url("${pageBgUrl}")`}:undefined}>
      {activeWorkspace.type==='demo'&&<div className="demo-banner">
        <span className="demo-banner-ic">🧪</span>
        <span className="demo-banner-tx"><b>You’re exploring the demo.</b> Edit anything —
          nothing is saved until you keep it.</span>
        <button className="btn primary sm" onClick={()=>setModal({type:'create-workspace'})}>
          Keep this workspace</button>
        <button className="btn ghost sm" onClick={goHome}>Exit demo</button>
      </div>}
      {isDashboard
        ? <>{pageTopbar('🏠','Home')}
            <Dashboard nodes={nodes} favorites={favorites} openPage={openPage}
              addTop={()=>addNamedPage(null)} setModal={setModal} activeWorkspace={activeWorkspace}/>
          </>
        : isTrashPage
        ? <>{pageTopbar('🗑️','Trash')}
            <TrashPage nodes={nodes} restore={restore} deleteForever={deleteForever} raw={activeWorkspace?.raw}/></>
        : isArchivePage
        ? <>{pageTopbar('📦','Archive')}
            <ArchivePage nodes={nodes} unarchiveNode={unarchiveNode} deleteForever={deleteForever}/></>
        : isTemplatesPage
        ? <>{pageTopbar('🧩','Templates')}
            <TemplatesPage create={createFromTemplate}/></>
        : <>
            <div className="bar">{tabBar}<Topbar node={node} nodes={nodes} openPage={openPage}
              toggleSidebar={()=>setSidebarOpen(o=>!o)} sidebarOpen={sidebarOpen}
              toggleFav={toggleFav} isFav={node&&favorites.includes(node.id)} setModal={setModal}
              downloadPage={downloadPage} activeWorkspace={activeWorkspace} onGoHome={goHome}
              saveState={saveState} update={updateNode} commitRename={commitRename}
              pendingRename={pendingRename}
              pendingIsCreate={pendingIsCreate}
              clearPendingRename={clearPendingRename}
              readMode={readMode} setReadMode={setReadMode}/></div>
            {node&&renderPageEditor(node)}
          </>}
    </div>
  </>;
}

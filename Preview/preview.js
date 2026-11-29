/* =============================================================
   Visualizar Proyectos · Cod-Hestudio
   - Lee los proyectos del editor (IndexedDB "cod-hestudio", tienda "projects")
   - Logo: logo/favicon (png, svg, jpg, webp) de la carpeta; si no hay, el icono del editor
   - Los proyectos se sirven con sw.js desde /Preview/vfs/<id>/, así los iframes,
     fetch y rutas relativas funcionan como en un servidor real
   ============================================================= */
(function () {
  'use strict';

  const EDITOR_DB = 'cod-hestudio';
  const EDITOR_DB_VERSION = 1;
  const EDITOR_STORE = 'projects';
  const LS_THEME = 'cod-hestudio-theme';
  const LS_LOGOS = 'cod-hestudio-visualizar:logos';
  const MAX_LOGO_BYTES = 200 * 1024;
  const LOGO_NAME = /^(logo|favicon|icon)\.(png|svg|jpe?g|webp)$/i;
  const MIME = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
    svg: 'image/svg+xml', ico: 'image/x-icon', woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf'
  };
  let VFS_BASE = null;   // ruta de los archivos virtuales, se calcula con el alcance del Service Worker
  let VFS_URL = null;

  const $ = id => document.getElementById(id);
  const viewList = $('viewList');
  const viewRun = $('viewRun');
  const runFrame = $('runFrame');
  const toastEl = $('toast');

  let projects = [];     // { id, name, icon, handle, logo, entry }
  let logoCache = loadLogoCache();
  let run = null;        // { id, name, entry, handle }
  let swReady = null;

  // ---------------- Utilidades ----------------
  function isLocal(u) {
    return !!u && !/^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(u.trim());
  }
  function resolvePath(fromFile, href) {
    const clean = href.split('#')[0].split('?')[0];
    const parts = clean.startsWith('/') ? [] : fromFile.split('/').slice(0, -1);
    for (const seg of clean.replace(/^\/+/, '').split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') parts.pop();
      else parts.push(seg);
    }
    try { return decodeURIComponent(parts.join('/')); }
    catch (_) { return parts.join('/'); }
  }
  function mimeOf(path) {
    return MIME[(path.split('.').pop() || '').toLowerCase()] || 'application/octet-stream';
  }
  function refreshIcons() {
    if (window.lucide) try { lucide.createIcons(); } catch (_) {}
  }
  function toast(msg, isErr) {
    toastEl.textContent = msg;
    toastEl.className = 'toast' + (isErr ? ' err' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { toastEl.className = 'toast hidden'; }, 3000);
  }
  function reportError(err) {
    console.error(err);
    toast(err && err.message ? err.message : 'Ocurrió un error', true);
  }
  function setFoot(text) { $('footText').textContent = text; }
  // Color de la barra del sistema: igual que el fondo superior del tema actual
  function setThemeColor() {
    const meta = $('themeColorMeta');
    if (!meta) return;
    const dark = document.documentElement.classList.contains('dark');
    meta.setAttribute('content', dark ? '#161B26' : '#FFFFFF');
  }
  function showView(name) {
    viewList.classList.toggle('hidden', name !== 'list');
    viewRun.classList.toggle('hidden', name !== 'run');
    $('listHead').classList.toggle('hidden', name !== 'list');
    $('runHead').classList.toggle('hidden', name !== 'run');
    $('vTitle').textContent = name === 'run' && run ? run.name : 'Proyectos del editor';
    renderSidebar();
    refreshIcons();
    setThemeColor();
  }

  // Lista lateral: mismos proyectos que el editor (220px, como su barra de Proyectos)
  function renderSidebar() {
    const ul = $('projectsList');
    if (!ul) return;
    ul.innerHTML = '';
    for (const p of projects) {
      const li = document.createElement('li');
      li.className = 'project-item' + (run && run.id === p.id ? ' active' : '');
      li.title = p.name;
      if (p.logo) {
        const im = new Image();
        im.alt = '';
        im.src = p.logo;
        li.appendChild(im);
      } else {
        li.innerHTML = `<i data-lucide="${p.icon || 'folder'}"></i>`;
      }
      const label = document.createElement('span');
      label.textContent = (p.name.trim().split(/\s+/)[0] || p.name);
      li.appendChild(label);
      li.addEventListener('click', () => openProject(p).catch(reportError));
      ul.appendChild(li);
    }
    refreshIcons();
  }

  // ---------------- Proyectos del editor ----------------
  function openEditorDB() {
    return new Promise((res, rej) => {
      // Misma versión y esquema que el editor, para no romper su base de datos
      const r = indexedDB.open(EDITOR_DB, EDITOR_DB_VERSION);
      r.onupgradeneeded = e => {
        const d = e.target.result;
        if (!d.objectStoreNames.contains(EDITOR_STORE)) {
          d.createObjectStore(EDITOR_STORE, { keyPath: 'id' });
        }
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }

  async function readEditorProjects() {
    const db = await openEditorDB();
    try {
      if (!db.objectStoreNames.contains(EDITOR_STORE)) return [];
      return await new Promise((res, rej) => {
        const req = db.transaction(EDITOR_STORE, 'readonly').objectStore(EDITOR_STORE).getAll();
        req.onsuccess = () => res(req.result || []);
        req.onerror = () => rej(req.error);
      });
    } finally {
      db.close();
    }
  }

  // ---------------- Acceso a archivos ----------------
  async function getFileHandle(root, path) {
    const parts = path.split('/').filter(Boolean);
    const name = parts.pop();
    let dir = root;
    for (const p of parts) dir = await dir.getDirectoryHandle(p);
    return dir.getFileHandle(name);
  }
  async function readDataURL(root, path) {
    const file = await (await getFileHandle(root, path)).getFile();
    const blob = new Blob([await file.arrayBuffer()], { type: mimeOf(path) });
    return new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.onerror = () => rej(r.error);
      r.readAsDataURL(blob);
    });
  }
  async function listHtml(root, prefix = '', depth = 0, out = []) {
    if (depth > 4 || out.length >= 300) return out;
    for await (const [name, h] of root.entries()) {
      if (name.startsWith('.') || name === 'node_modules') continue;
      const rel = prefix + name;
      if (h.kind === 'directory') await listHtml(h, rel + '/', depth + 1, out);
      else if (/\.html?$/i.test(name)) out.push(rel);
    }
    return out.sort((a, b) => a.localeCompare(b));
  }
  async function findLogoPaths(root, prefix = '', depth = 0, out = []) {
    if (depth > 2 || out.length > 200) return out;
    for await (const [name, h] of root.entries()) {
      if (name.startsWith('.') || name === 'node_modules') continue;
      if (h.kind === 'directory') await findLogoPaths(h, prefix + name + '/', depth + 1, out);
      else if (LOGO_NAME.test(name)) out.push(prefix + name);
    }
    return out;
  }
  function rankLogo(path) {
    const name = path.split('/').pop().toLowerCase();
    const kind = name.startsWith('logo') ? 0 : name.startsWith('favicon') ? 1 : 2;
    return kind * 100 + path.split('/').length;
  }
  async function getLogo(project) {
    if (project.id in logoCache) return logoCache[project.id];
    let logo = '';
    try {
      const paths = (await findLogoPaths(project.handle)).sort((a, b) => rankLogo(a) - rankLogo(b));
      for (const p of paths) {
        const url = await readDataURL(project.handle, p);
        if (url.length <= MAX_LOGO_BYTES * 1.37) { logo = url; break; }
      }
    } catch (_) {}
    logoCache[project.id] = logo;
    saveLogoCache();
    return logo;
  }
  function loadLogoCache() {
    try { return JSON.parse(localStorage.getItem(LS_LOGOS)) || {}; }
    catch (_) { return {}; }
  }
  function saveLogoCache() {
    try { localStorage.setItem(LS_LOGOS, JSON.stringify(logoCache)); } catch (_) {}
  }

  // ---------------- Service Worker: archivos del proyecto ----------------
  // sw.js pide aquí cada archivo; esta página tiene el acceso a la carpeta
  function onSwMessage(e) {
    const d = e.data;
    if (!d || d.type !== 'vfs-read') return;
    const port = e.ports && e.ports[0];
    if (!port) return;

    const p = projects.find(x => x.id === d.id);
    if (!p) { port.postMessage({ error: 'proyecto no encontrado' }); return; }

    getFileHandle(p.handle, d.path)
      .then(fh => fh.getFile())
      .then(file => port.postMessage(
        file.lastModified === d.known
          ? { same: true }
          : { blob: file, lastModified: file.lastModified }
      ))
      .catch(err => port.postMessage({ error: String(err && err.message || err) }));
  }

  async function ensureServiceWorker() {
    if (!('serviceWorker' in navigator)) {
      throw new Error('Este navegador no permite Service Worker');
    }
    if (!swReady) {
      swReady = (async () => {
        navigator.serviceWorker.addEventListener('message', onSwMessage);
        // sw.js vive en la raíz del sitio y controla también el editor y Preview
        const reg = await navigator.serviceWorker.register(new URL('../sw.js', location.href).href, {
          scope: new URL('../', location.href).pathname
        });
        await navigator.serviceWorker.ready;
        VFS_URL = new URL('vfs/', reg.scope).href;
        VFS_BASE = new URL(VFS_URL).pathname;
        // La primera vez, la página necesita recargarse para quedar controlada
        if (!navigator.serviceWorker.controller && !sessionStorage.getItem('cdh-sw-reload')) {
          sessionStorage.setItem('cdh-sw-reload', '1');
          location.reload();
        }
      })();
    }
    return swReady;
  }

  function vfsUrl(id, path) {
    const segs = path.split('/').map(encodeURIComponent).join('/');
    return new URL(encodeURIComponent(id) + '/' + segs, VFS_URL).href;
  }

  // Ruta actual dentro del proyecto (la conoce el iframe porque es del mismo origen)
  function currentPagePath() {
    const loc = runFrame.contentWindow.location;
    const prefix = VFS_BASE + encodeURIComponent(run.id) + '/';
    if (!loc.pathname.startsWith(prefix)) return null;
    return decodeURIComponent(loc.pathname.slice(prefix.length));
  }

  function syncSelect(path) {
    const sel = $('pageSelect');
    if (![...sel.options].some(o => o.value === path)) sel.add(new Option(path, path));
    sel.value = path;
    setFoot('Viendo: ' + path);
  }

  // ---------------- Feed de publicaciones ----------------
  function renderList() {
    const feed = $('projectFeed');
    feed.innerHTML = '';
    $('emptyState').classList.toggle('hidden', projects.length > 0);
    setFoot(projects.length
      ? projects.length + (projects.length === 1 ? ' proyecto' : ' proyectos')
      : '');

    for (const p of projects) {
      const post = document.createElement('article');
      post.className = 'post';

      // Cabecera: avatar + nombre
      const head = document.createElement('div');
      head.className = 'post-head';
      const avatar = document.createElement('div');
      avatar.className = 'avatar';
      if (p.logo) {
        const im = new Image();
        im.alt = '';
        im.src = p.logo;
        avatar.appendChild(im);
      } else {
        avatar.innerHTML = `<i data-lucide="${p.icon || 'folder'}"></i>`;
      }
      const meta = document.createElement('div');
      meta.className = 'post-meta';
      const name = document.createElement('strong');
      name.textContent = p.name;
      const sub = document.createElement('span');
      sub.textContent = p.entry || 'index.html';
      meta.append(name, sub);
      head.append(avatar, meta);

      // Imagen 1:1
      const media = document.createElement('button');
      media.type = 'button';
      media.className = 'media';
      media.title = 'Abrir ' + p.name;
      if (p.logo) {
        const bg = new Image();
        bg.className = 'media-bg';
        bg.alt = '';
        bg.src = p.logo;
        const fg = new Image();
        fg.className = 'media-fg';
        fg.alt = p.name;
        fg.src = p.logo;
        media.append(bg, fg);
      } else {
        const art = document.createElement('div');
        art.className = 'media-art';
        art.innerHTML = `<i data-lucide="${p.icon || 'folder'}"></i>`;
        media.appendChild(art);
      }
      media.addEventListener('click', () => openProject(p).catch(reportError));

      // Pie: archivo de entrada + botón abrir
      const actions = document.createElement('div');
      actions.className = 'post-actions';
      const file = document.createElement('span');
      file.className = 'post-file';
      file.textContent = p.entry || 'index.html';
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'open-btn';
      open.innerHTML = '<i data-lucide="play"></i><span>Abrir</span>';
      open.addEventListener('click', () => openProject(p).catch(reportError));
      actions.append(file, open);

      post.append(head, media, actions);
      feed.appendChild(post);
    }
    refreshIcons();
  }

  async function loadProjects() {
    let records = [];
    try { records = await readEditorProjects(); }
    catch (err) { console.error(err); }

    projects = records.map(r => ({
      id: r.id, name: r.name || 'Proyecto', icon: r.icon || 'folder',
      handle: r.handle, logo: '', entry: null
    }));
    renderList();
    renderSidebar();

    // Logos y página de entrada se completan en segundo plano
    for (const p of projects) {
      const [logo, pages] = await Promise.all([
        getLogo(p),
        listHtml(p.handle).catch(() => [])
      ]);
      p.logo = logo;
      p.entry = pages.includes('index.html')
        ? 'index.html'
        : (pages.find(x => !x.includes('/')) || pages[0] || 'index.html');
      renderList();
      renderSidebar();
    }
  }

  // ---------------- Abrir proyecto ----------------
  async function openProject(p) {
    let perm = await p.handle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') perm = await p.handle.requestPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
      toast('Sin permiso para leer la carpeta. Ábrela en el editor y vuelve a intentar.', true);
      return;
    }

    await ensureServiceWorker();

    run = { id: p.id, name: p.name, entry: p.entry || 'index.html', handle: p.handle };
    $('runName').textContent = p.name;

    const pages = await listHtml(p.handle).catch(() => []);
    const sel = $('pageSelect');
    sel.innerHTML = '';
    for (const page of (pages.length ? pages : [run.entry])) sel.add(new Option(page, page));

    showView('run');
    runFrame.src = vfsUrl(run.id, run.entry);
    syncSelect(run.entry);
  }

  function closeRun() {
    run = null;
    runFrame.src = 'about:blank';
    showView('list');
    renderList();
  }

  // ---------------- Tema ----------------
  function toggleTheme() {
    const dark = !document.documentElement.classList.contains('dark');
    document.documentElement.classList.toggle('dark', dark);
    try { localStorage.setItem(LS_THEME, dark ? 'dark' : 'light'); } catch (_) {}
    setThemeColor();
  }

  // ---------------- Lista lateral visible u oculta ----------------
  function setSidebar(open) {
    document.querySelector('.workspace').classList.toggle('sb-hidden', !open);
    const b = $('btnSidebar');
    b.innerHTML = `<i data-lucide="${open ? 'eye' : 'eye-off'}"></i>`;
    b.title = open ? 'Ocultar proyectos' : 'Mostrar proyectos';
    try { localStorage.setItem('cod-hestudio-visualizar:sidebar', open ? '1' : '0'); } catch (_) {}
    refreshIcons();
  }

  // ---------------- Inicio ----------------
  function init() {
    $('btnTheme').addEventListener('click', toggleTheme);
    $('btnSidebar').addEventListener('click', () => {
      setSidebar(document.querySelector('.workspace').classList.contains('sb-hidden'));
    });
    setSidebar(localStorage.getItem('cod-hestudio-visualizar:sidebar') !== '0');
    $('btnBack').addEventListener('click', closeRun);
    $('btnBackPage').addEventListener('click', () => {
      try { runFrame.contentWindow.history.back(); } catch (_) {}
    });
    $('btnReload').addEventListener('click', () => {
      try { runFrame.contentWindow.location.reload(); } catch (_) {}
    });
    $('pageSelect').addEventListener('change', e => {
      if (!run) return;
      runFrame.src = vfsUrl(run.id, e.target.value);
      syncSelect(e.target.value);
    });

    // Al navegar dentro del proyecto (enlaces, redirecciones), actualiza el selector y la barra
    runFrame.addEventListener('load', () => {
      if (!run) return;
      try {
        const path = currentPagePath();
        if (path) syncSelect(path);
      } catch (_) {}
    });

    setThemeColor();
    showView('list');
    loadProjects();
  }

  document.addEventListener('DOMContentLoaded', init);
})();

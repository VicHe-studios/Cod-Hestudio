/* =========================================================
   Plugin: Preview (v2.1.0)
   Vista previa flotante multi-ventana dentro del editor.
   - Varias ventanas simultáneas, cada una con su propio iframe.
   - Cerrar destruye el iframe (detiene la página).
   - Minimizar sólo oculta (mantiene la sesión/scroll).
   - Formatos: 16:9 (YouTube), 9:16 (TikTok/Reels), 1:1 (Instagram).
   ========================================================= */

CodHestudio.register({
  id: 'preview',
  name: 'Preview',
  icon: 'app-window',
  description: 'Vista previa flotante con formatos 16:9, 9:16 y 1:1. Permite varias ventanas a la vez.',
  version: '2.1.0',

  activate(ctx) {
    const EDITOR_DB = 'cod-hestudio';
    const EDITOR_DB_VERSION = 1;
    const EDITOR_STORE = 'projects';

    const RATIOS = {
      '16:9': { dw: 1280, dh: 720,  name: 'YouTube (horizontal 16:9)' },
      '9:16': { dw: 720,  dh: 1280, name: 'TikTok / Reels (vertical 9:16)' },
      '1:1':  { dw: 1000, dh: 1000, name: 'Instagram (cuadrado 1:1)' },
    };
    const TITLE_H = 42;
    const MIN_W = 480;
    const MIN_H = 240;
    const MIN_BAR_W = 320;

    // ---------- Estado compartido ----------
    let vfsUrl = null;
    let swReady = null;
    const handles = new Map();
    const instances = new Set();
    let topZ = 2000;

    function openEditorDB() {
      return new Promise((res, rej) => {
        const r = indexedDB.open(EDITOR_DB, EDITOR_DB_VERSION);
        r.onupgradeneeded = e => {
          const d = e.target.result;
          if (!d.objectStoreNames.contains(EDITOR_STORE)) d.createObjectStore(EDITOR_STORE, { keyPath: 'id' });
        };
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
    }
    async function readRecords() {
      const db = await openEditorDB();
      try {
        if (!db.objectStoreNames.contains(EDITOR_STORE)) return [];
        return await new Promise((res, rej) => {
          const req = db.transaction(EDITOR_STORE, 'readonly').objectStore(EDITOR_STORE).getAll();
          req.onsuccess = () => res(req.result || []);
          req.onerror = () => rej(req.error);
        });
      } finally { db.close(); }
    }
    async function handleFor(id) {
      if (!handles.has(id)) {
        for (const r of await readRecords()) handles.set(r.id, r.handle);
      }
      return handles.get(id) || null;
    }

    async function onSwMessage(e) {
      const d = e.data;
      if (!d || d.type !== 'vfs-read') return;
      const port = e.ports && e.ports[0];
      if (!port) return;
      try {
        const root = await handleFor(d.id);
        if (!root) { port.postMessage({ error: 'proyecto no encontrado' }); return; }
        let dir = root;
        const parts = d.path.split('/').filter(Boolean);
        const name = parts.pop();
        for (const p of parts) dir = await dir.getDirectoryHandle(p);
        const file = await (await dir.getFileHandle(name)).getFile();
        port.postMessage(
          file.lastModified === d.known
            ? { same: true }
            : { blob: file, lastModified: file.lastModified }
        );
      } catch (err) {
        port.postMessage({ error: String((err && err.message) || err) });
      }
    }

    async function ensureServiceWorker() {
      if (!('serviceWorker' in navigator)) throw new Error('Este navegador no permite Service Worker');
      if (!swReady) {
        swReady = (async () => {
          navigator.serviceWorker.addEventListener('message', onSwMessage);
          const reg = await navigator.serviceWorker.register(new URL('../sw.js', location.href).href, {
            scope: new URL('../', location.href).pathname
          });
          await navigator.serviceWorker.ready;
          vfsUrl = new URL('vfs/', reg.scope).href;
        })();
      }
      return swReady;
    }

    function fileUrl(id, path) {
      const segs = path.split('/').map(encodeURIComponent).join('/');
      return new URL(encodeURIComponent(id) + '/' + segs, vfsUrl).href;
    }

    function pickPage(project) {
      const tab = ctx.actions.getActiveTab();
      if (tab && /\.html?$/i.test(tab.path)) return tab.path;
      const index = project.tree.find(n => n.kind === 'file' && n.name.toLowerCase() === 'index.html');
      if (index) return index.path;
      const firstHtml = project.tree.find(n => n.kind === 'file' && /\.html?$/i.test(n.name));
      return firstHtml ? firstHtml.path : null;
    }

    function button(html, title, onClick) {
      const b = document.createElement('button');
      b.type = 'button';
      b.title = title;
      b.innerHTML = html;
      b.style.cssText = [
        'min-width:32px', 'height:30px', 'padding:0 9px', 'border-radius:8px', 'flex-shrink:0',
        'border:1px solid #475467', 'background:#1F242F', 'color:#F5F5F6',
        'font:600 13px Inter,system-ui,sans-serif', 'cursor:pointer',
        'display:inline-flex', 'align-items:center', 'justify-content:center'
      ].join(';');
      b.addEventListener('click', onClick);
      return b;
    }

    function layoutAll() {
      for (const inst of instances) inst.layout();
    }
    window.addEventListener('resize', layoutAll);

    // ================================================================
    //  Ventana individual (cada click en Preview crea una)
    // ================================================================
    function createWindow(staggerIndex) {
      let api;

      const st = {
        panel: null, body: null, frame: null, titleEl: null, backBtn: null,
        ratioBtns: {}, ratio: '16:9', minimized: false, minBtn: null, minHide: [],
        box: { x: 0, y: 0, w: 0, h: 0 },
        currentProjectId: null, currentPage: null, navStack: [],
        closed: false,
      };

      // -------- utilidades por ventana --------
      function currentPath() {
        if (!st.frame || !st.currentProjectId) return null;
        const prefix = new URL(encodeURIComponent(st.currentProjectId) + '/', vfsUrl).pathname;
        const pathname = st.frame.contentWindow.location.pathname;
        if (!pathname.startsWith(prefix)) return null;
        return decodeURIComponent(pathname.slice(prefix.length));
      }

      function markRatio() {
        for (const [key, b] of Object.entries(st.ratioBtns)) {
          const on = key === st.ratio;
          b.style.background = on ? '#7F56D9' : '#1F242F';
          b.style.borderColor = on ? '#9B7BEA' : '#475467';
        }
      }

      function fit(availW, availH) {
        const r = RATIOS[st.ratio].dw / RATIOS[st.ratio].dh;
        let w = Math.max(availW, MIN_W);
        let h = w / r;
        if (h > availH) { h = availH; w = h * r; }
        return { w: Math.floor(w), h: Math.floor(h) };
      }

      function clamp() {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        st.box.w = Math.max(MIN_W, Math.min(st.box.w, vw));
        st.box.h = Math.max(MIN_H, Math.min(st.box.h, vh));
        st.box.x = Math.max(0, Math.min(st.box.x, vw - st.box.w));
        st.box.y = Math.max(0, Math.min(st.box.y, vh - st.box.h));
      }

      function layout() {
        if (!st.panel || !st.body || st.panel.style.display === 'none' || st.closed) return;

        if (st.minimized) {
          const bar = document.querySelector('.statusbar');
          const bottomGap = (bar ? bar.offsetHeight : 0) + 12;
          let minCount = 0;
          for (const other of instances) {
            if (other === api) break;
            if (other.st.minimized) minCount++;
          }
          const rightOffset = 12 + minCount * (MIN_BAR_W + 8);
          Object.assign(st.panel.style, {
            left: Math.max(0, window.innerWidth - MIN_BAR_W - rightOffset) + 'px',
            top: (window.innerHeight - bottomGap - TITLE_H) + 'px',
            width: MIN_BAR_W + 'px', height: TITLE_H + 'px'
          });
          return;
        }

        clamp();
        const f = fit(st.box.w, st.box.h - TITLE_H);
        Object.assign(st.panel.style, {
          left: st.box.x + 'px', top: st.box.y + 'px',
          width: f.w + 'px', height: (f.h + TITLE_H) + 'px', borderRadius: '12px'
        });

        const { dw, dh } = RATIOS[st.ratio];
        const bw = st.body.clientWidth;
        const bh = st.body.clientHeight;
        const s = Math.min(bw / dw, bh / dh);
        st.frame.style.width = dw + 'px';
        st.frame.style.height = dh + 'px';
        st.frame.style.transform = `scale(${s})`;
        st.frame.style.left = ((bw - dw * s) / 2) + 'px';
        st.frame.style.top = ((bh - dh * s) / 2) + 'px';
        markRatio();
      }

      function setRatio(key) {
        if (key === st.ratio) return;
        const r = RATIOS[key].dw / RATIOS[key].dh;
        const area = st.panel.offsetWidth * (st.panel.offsetHeight - TITLE_H);
        const h = Math.sqrt(area / r);
        st.ratio = key;
        st.box.w = Math.round(h * r);
        st.box.h = Math.round(h) + TITLE_H;
        layout();
      }

      function resizeBy(factor) {
        st.box.w = Math.round(st.box.w * factor);
        st.box.h = Math.round(st.box.h * factor);
        layout();
      }

      function defaultBox() {
        const h = Math.round(window.innerHeight * 0.75);
        const w = Math.round(h * RATIOS[st.ratio].dw / RATIOS[st.ratio].dh);
        const off = staggerIndex * 24;
        st.box = {
          w, h: h + TITLE_H,
          x: Math.round((window.innerWidth - w) / 2) + off,
          y: Math.round((window.innerHeight - h) / 2) + off,
        };
      }

      function drag(handle) {
        let sx, sy, ox, oy, active = false;
        handle.addEventListener('pointerdown', e => {
          if (e.target.tagName === 'BUTTON') return;
          if (st.minimized) { setMinimized(false); return; }
          active = true; sx = e.clientX; sy = e.clientY; ox = st.box.x; oy = st.box.y;
          handle.setPointerCapture(e.pointerId);
        });
        handle.addEventListener('pointermove', e => {
          if (!active) return;
          st.box.x = ox + (e.clientX - sx);
          st.box.y = oy + (e.clientY - sy);
          layout();
        });
        const end = () => { active = false; };
        handle.addEventListener('pointerup', end);
        handle.addEventListener('pointercancel', end);
      }

      function resizeFrom(grip) {
        let sx, sy, ow, oh, active = false;
        grip.addEventListener('pointerdown', e => {
          active = true; sx = e.clientX; sy = e.clientY;
          ow = st.panel.offsetWidth; oh = st.panel.offsetHeight;
          grip.setPointerCapture(e.pointerId);
          e.stopPropagation();
        });
        grip.addEventListener('pointermove', e => {
          if (!active) return;
          st.box.w = ow + (e.clientX - sx);
          st.box.h = oh + (e.clientY - sy);
          layout();
        });
        const end = () => { active = false; };
        grip.addEventListener('pointerup', end);
        grip.addEventListener('pointercancel', end);
      }

      function setMinimized(on) {
        st.minimized = on;
        if (!st.panel) return;
        st.body.style.display = on ? 'none' : '';
        st.minHide.forEach(({ el, disp }) => { el.style.display = on ? 'none' : disp; });
        if (st.backBtn) st.backBtn.style.display = on ? 'none' : (st.navStack.length ? 'inline-flex' : 'none');
        st.minBtn.textContent = on ? '⌃' : '⌄';
        st.minBtn.title = on ? 'Restaurar' : 'Minimizar (se queda abajo a la derecha)';
        layoutAll();
      }

      function toggleMinimize() { setMinimized(!st.minimized); }

      function ensurePanel() {
        if (st.panel) return;

        st.panel = document.createElement('div');
        st.panel.className = 'preview-panel';
        st.panel.style.cssText = [
          'position:fixed', 'z-index:' + (++topZ), 'display:none', 'flex-direction:column',
          'background:#0C111D', 'border:1px solid #475467', 'overflow:hidden',
          'box-shadow:0 12px 40px rgba(0,0,0,0.45)', 'box-sizing:border-box'
        ].join(';');
        st.panel.addEventListener('pointerdown', () => {
          st.panel.style.zIndex = ++topZ;
        }, true);

        const title = document.createElement('div');
        title.style.cssText = [
          'height:' + TITLE_H + 'px', 'flex-shrink:0', 'display:flex', 'align-items:center',
          'gap:6px', 'padding:0 8px', 'background:#161B26', 'border-bottom:1px solid #333741',
          'color:#F5F5F6', 'font:600 13px Inter,system-ui,sans-serif', 'cursor:move',
          'user-select:none', 'touch-action:none', 'min-width:0', 'overflow-x:auto', 'scrollbar-width:none'
        ].join(';');

        st.titleEl = document.createElement('span');
        st.titleEl.style.cssText = 'flex:1;min-width:60px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding-left:4px';
        st.titleEl.textContent = 'Vista previa';

        st.backBtn = button('←', 'Página anterior', () => {
          try { st.frame.contentWindow.history.back(); } catch (_) {}
        });

        const ratioGroup = document.createElement('div');
        ratioGroup.style.cssText = 'display:flex;gap:4px;flex-shrink:0';
        for (const key of Object.keys(RATIOS)) {
          const b = button(key, RATIOS[key].name, () => setRatio(key));
          st.ratioBtns[key] = b;
          ratioGroup.appendChild(b);
        }

        const zoomOut = button('−', 'Ventana más pequeña', () => resizeBy(0.85));
        const zoomIn = button('+', 'Ventana más grande', () => resizeBy(1.15));
        const reload = button('⟳', 'Recargar', () => {
          try { st.frame.contentWindow.location.reload(); } catch (_) {}
        });
        st.minBtn = button('⌄', 'Minimizar (se queda abajo a la derecha)', toggleMinimize);
        const close = button('Cerrar', 'Cerrar vista previa (detiene la página)', closeWindow);

        st.minHide = [
          { el: ratioGroup, disp: 'flex' },
          { el: zoomOut, disp: 'inline-flex' },
          { el: zoomIn, disp: 'inline-flex' },
          { el: reload, disp: 'inline-flex' },
        ];

        title.append(st.backBtn, st.titleEl, ratioGroup, zoomOut, zoomIn, reload, st.minBtn, close);
        drag(title);

        st.body = document.createElement('div');
        st.body.style.cssText = 'flex:1;position:relative;overflow:hidden;background:#0C111D;min-height:0';

        st.frame = document.createElement('iframe');
        st.frame.setAttribute('title', 'Vista previa');
        st.frame.style.cssText = 'position:absolute;top:0;left:0;border:0;background:#fff;transform-origin:0 0';
        st.frame.addEventListener('load', () => {
          if (st.closed) return;
          try {
            const p = currentPath();
            if (p) { st.currentPage = p; if (st.titleEl) st.titleEl.textContent = 'Vista previa · ' + p; }
          } catch (_) {}
        });

        const grip = document.createElement('div');
        grip.style.cssText = [
          'position:absolute', 'right:0', 'bottom:0', 'width:22px', 'height:22px',
          'cursor:nwse-resize', 'touch-action:none', 'z-index:3',
          'background:linear-gradient(135deg, transparent 50%, #7F56D9 50%)'
        ].join(';');
        resizeFrom(grip);

        st.body.append(st.frame, grip);
        st.panel.append(title, st.body);
        document.body.appendChild(st.panel);
      }

      // -------- ciclo de vida --------
      function show() {
        ensurePanel();
        if (!st.box.w) defaultBox();
        if (st.minimized) setMinimized(false);
        st.panel.style.display = 'flex';
        st.panel.style.zIndex = ++topZ;
        requestAnimationFrame(layout);
      }

      // Cerrar de verdad: navega a about:blank (corta timers/sockets) y remueve el nodo
      function closeWindow() {
        if (st.closed) return;
        st.closed = true;
        if (st.frame) {
          try { st.frame.src = 'about:blank'; } catch (_) {}
        }
        if (st.panel) st.panel.remove();
        st.panel = null; st.body = null; st.frame = null;
        instances.delete(api);
        layoutAll();
      }

      async function open(project, pagePath, remember) {
        if (st.closed) return;
        await ensureServiceWorker();
        if (st.closed) return;
        if (remember && st.currentPage) st.navStack.push(st.currentPage);
        st.currentProjectId = project.id;
        st.currentPage = pagePath;
        st.frame.src = fileUrl(project.id, pagePath);
        if (st.titleEl) st.titleEl.textContent = 'Vista previa · ' + pagePath;
        st.backBtn.style.display = st.navStack.length ? 'inline-flex' : 'none';
      }

      api = { st, show, open, close: closeWindow, layout };
      return api;
    }

    // ================================================================
    //  Abrir una ventana nueva (cada click en el botón)
    // ================================================================
    async function openPreview() {
      const project = ctx.actions.getActiveProject();
      if (!project) {
        ctx.actions.setStatus('Abrí un proyecto primero', true);
        return;
      }
      const pagePath = pickPage(project);
      if (!pagePath) {
        ctx.actions.setStatus('No hay ninguna página HTML en el proyecto', true);
        return;
      }
      handles.set(project.id, project.handle);

      const win = createWindow(instances.size);
      instances.add(win);
      win.show();
      try {
        await win.open(project, pagePath, false);
        ctx.actions.setStatus(`Vista previa: ${pagePath}`);
      } catch (err) {
        console.error(err);
        ctx.actions.setStatus(`Error en la vista previa: ${err.message}`, true);
        win.close();
      }
    }

    // ---------- Botón de la barra inferior ----------
    const actionsBox = document.querySelector('.statusbar-actions');
    const previewBtn = document.createElement('button');
    previewBtn.type = 'button';
    previewBtn.id = 'preview-btn';
    previewBtn.className = 'statusbar-btn';
    previewBtn.title = 'Nueva vista previa (podés abrir varias)';
    previewBtn.innerHTML = '<i data-lucide="play"></i><span class="statusbar-btn-label">Preview</span>';
    previewBtn.addEventListener('click', openPreview);
    if (actionsBox) actionsBox.insertBefore(previewBtn, actionsBox.firstChild);
    if (window.lucide) lucide.createIcons();

    // Al guardar, recargar todas las ventanas abiertas (incluye minimizadas)
    ctx.on('file:save', () => {
      for (const inst of instances) {
        if (inst.st.closed || !inst.st.panel || !inst.st.frame) continue;
        try { inst.st.frame.contentWindow.location.reload(); } catch (_) {}
      }
    });

    ctx.cleanup(() => {
      previewBtn.remove();
      window.removeEventListener('resize', layoutAll);
      for (const inst of [...instances]) inst.close();
      navigator.serviceWorker && navigator.serviceWorker.removeEventListener('message', onSwMessage);
    });
  },
});
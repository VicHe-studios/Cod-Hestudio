/* =========================================================
   Plugin: MD Lover
   Vista previa de Markdown en una ventana flotante dentro de la
   app (sin popups). Se mueve, se redimensiona y se actualiza
   mientras escribes. Usa marked y DOMPurify desde jsDelivr
   (versiones fijas). Las imágenes locales se incrustan.
   ========================================================= */

const __mdLibs = {
  marked: 'https://cdn.jsdelivr.net/npm/marked@12.0.2/marked.min.js',
  purify: 'https://cdn.jsdelivr.net/npm/dompurify@3.1.6/dist/purify.min.js',
};

function __mdLoadScript(src) {
  return new Promise((resolve, reject) => {
    // Monaco define una función global `define` (AMD). Si está presente, la librería
    // no se registra como global, así que la ocultamos mientras carga.
    const savedDefine = window.define;
    window.define = undefined;
    const restore = () => { window.define = savedDefine; };

    const s = document.createElement('script');
    s.src = src;
    s.onload = () => { restore(); resolve(); };
    s.onerror = () => { restore(); reject(new Error(`No se pudo cargar ${src}`)); };
    document.head.appendChild(s);
  });
}

async function __mdEnsureLibs() {
  if (!window.marked) await __mdLoadScript(__mdLibs.marked);
  if (!window.DOMPurify) await __mdLoadScript(__mdLibs.purify);
}

function __mdJoin(baseDir, rel) {
  const parts = [...(baseDir ? baseDir.split('/') : []), ...rel.split('/')];
  const out = [];
  for (const p of parts) {
    if (!p || p === '.') continue;
    if (p === '..') out.pop();
    else out.push(p);
  }
  return out.join('/');
}

function __mdDir(path) {
  return path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
}

async function __mdResolveFile(root, path) {
  const parts = path.split('/').filter(Boolean);
  if (!parts.length) return null;
  let dir = root;
  for (let i = 0; i < parts.length - 1; i++) {
    try { dir = await dir.getDirectoryHandle(parts[i]); }
    catch { return null; }
  }
  try { return await dir.getFileHandle(parts[parts.length - 1]); }
  catch { return null; }
}

function __mdReadDataURL(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

async function __mdRender(root, mdPath, text) {
  await __mdEnsureLibs();
  const raw = window.marked.parse(text, { gfm: true });
  const clean = window.DOMPurify.sanitize(raw);

  const wrap = document.createElement('div');
  wrap.innerHTML = clean;

  const dir = __mdDir(mdPath);
  for (const img of wrap.querySelectorAll('img[src]')) {
    const src = img.getAttribute('src');
    if (/^(https?:|data:|blob:|\/\/)/i.test(src)) continue;
    const clean = src.split(/[?#]/)[0].replace(/^\/+/, '');
    const handle = await __mdResolveFile(root, __mdJoin(src.startsWith('/') ? '' : dir, clean));
    if (handle) img.src = await __mdReadDataURL(await handle.getFile());
  }
  return wrap.innerHTML;
}

const __mdCss = `
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 32px 20px;
    font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
    background: #FFFFFF;
    color: #101828;
    line-height: 1.65;
  }
  article { max-width: 780px; margin: 0 auto; }
  h1, h2, h3 { line-height: 1.25; margin: 1.4em 0 0.6em; }
  h1 { font-size: 2rem; border-bottom: 1px solid #E4E7EC; padding-bottom: 0.3em; }
  h2 { font-size: 1.5rem; border-bottom: 1px solid #E4E7EC; padding-bottom: 0.25em; }
  p, ul, ol { margin: 0 0 1em; }
  a { color: #6941C6; }
  code {
    font-family: 'JetBrains Mono', Consolas, monospace;
    font-size: 0.88em;
    background: #F2F4F7;
    padding: 0.15em 0.35em;
    border-radius: 4px;
  }
  pre {
    background: #F2F4F7;
    padding: 14px 16px;
    border-radius: 8px;
    overflow-x: auto;
  }
  pre code { background: none; padding: 0; }
  blockquote {
    margin: 0 0 1em;
    padding: 0 1em;
    border-left: 3px solid #D0D5DD;
    color: #475467;
  }
  table { border-collapse: collapse; width: 100%; margin-bottom: 1em; }
  th, td { border: 1px solid #E4E7EC; padding: 8px 10px; text-align: left; }
  th { background: #F7F8FA; }
  img { max-width: 100%; height: auto; border-radius: 6px; }
  hr { border: none; border-top: 1px solid #E4E7EC; margin: 2em 0; }
`;

function __mdDocument(title, body) {
  const t = String(title).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${t}</title><style>${__mdCss}</style></head>
<body><article>${body}</article></body></html>`;
}

CodHestudio.register({
  id: 'mdlover',
  name: 'MD Lover',
  icon: 'file-text',
  description: 'Vista previa de Markdown flotante, redimensionable, que se actualiza mientras escribes.',
  version: '1.1.0',

  activate(ctx) {
    const TITLE_H = 42;
    const MIN_W = 480;   // ancho mínimo: que quepan los botones de la barra
    const MIN_H = 240;

    let panel = null;
    let body = null;
    let frame = null;
    let titleEl = null;
    let currentPath = null;
    let timer = null;
    let fullscreen = false;
    let pendingScroll = 0;
    let box = { x: 0, y: 0, w: 0, h: 0 };

    function currentMdTab() {
      const tab = ctx.actions.getActiveTab();
      return tab && /\.(md|markdown)$/i.test(tab.path) ? tab : null;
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

    function clamp() {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      box.w = Math.max(MIN_W, Math.min(box.w, vw));
      box.h = Math.max(MIN_H, Math.min(box.h, vh));
      box.x = Math.max(0, Math.min(box.x, vw - box.w));
      box.y = Math.max(0, Math.min(box.y, vh - box.h));
    }

    function layout() {
      if (!panel || panel.style.display === 'none') return;
      if (fullscreen) {
        Object.assign(panel.style, { left: '0px', top: '0px', width: '100%', height: '100%', borderRadius: '0' });
      } else {
        clamp();
        Object.assign(panel.style, {
          left: box.x + 'px', top: box.y + 'px',
          width: box.w + 'px', height: box.h + 'px', borderRadius: '12px'
        });
      }
    }

    function ensurePanel() {
      if (panel) return;

      panel = document.createElement('div');
      panel.id = 'mdlover-panel';
      panel.style.cssText = [
        'position:fixed', 'z-index:2000', 'display:none', 'flex-direction:column',
        'background:#0C111D', 'border:1px solid #475467', 'overflow:hidden',
        'box-shadow:0 12px 40px rgba(0,0,0,0.45)', 'box-sizing:border-box'
      ].join(';');

      const title = document.createElement('div');
      title.style.cssText = [
        'height:' + TITLE_H + 'px', 'flex-shrink:0', 'display:flex', 'align-items:center',
        'gap:6px', 'padding:0 8px', 'background:#161B26', 'border-bottom:1px solid #333741',
        'color:#F5F5F6', 'font:600 13px Inter,system-ui,sans-serif', 'cursor:move',
        'user-select:none', 'touch-action:none', 'min-width:0', 'overflow-x:auto', 'scrollbar-width:none'
      ].join(';');

      titleEl = document.createElement('span');
      titleEl.style.cssText = 'flex:1;min-width:60px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding-left:4px';
      titleEl.textContent = 'Vista previa';

      const zoomOut = button('−', 'Ventana más pequeña', () => resizeBy(0.85));
      const zoomIn = button('+', 'Ventana más grande', () => resizeBy(1.15));
      const full = button('⛶', 'Pantalla completa', () => { fullscreen = !fullscreen; layout(); });
      const close = button('Cerrar', 'Cerrar vista previa', hide);

      title.append(titleEl, zoomOut, zoomIn, full, close);
      drag(title);

      body = document.createElement('div');
      body.style.cssText = 'flex:1;position:relative;overflow:hidden;background:#FFFFFF;min-height:0';

      frame = document.createElement('iframe');
      frame.setAttribute('title', 'Vista previa Markdown');
      frame.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:0;background:#fff';
      // Al refrescar mientras escribes, vuelve a la posición en la que estabas
      frame.addEventListener('load', () => {
        if (pendingScroll && frame.contentWindow) frame.contentWindow.scrollTo(0, pendingScroll);
      });

      const grip = document.createElement('div');
      grip.style.cssText = [
        'position:absolute', 'right:0', 'bottom:0', 'width:22px', 'height:22px',
        'cursor:nwse-resize', 'touch-action:none', 'z-index:3',
        'background:linear-gradient(135deg, transparent 50%, #7F56D9 50%)'
      ].join(';');
      resizeFrom(grip);

      body.append(frame, grip);
      panel.append(title, body);
      document.body.appendChild(panel);

      if (window.ResizeObserver) new ResizeObserver(layout).observe(panel);
      window.addEventListener('resize', layout);
    }

    function drag(handle) {
      let sx, sy, ox, oy, active = false;
      handle.addEventListener('pointerdown', e => {
        if (e.target.tagName === 'BUTTON' || fullscreen) return;
        active = true; sx = e.clientX; sy = e.clientY; ox = box.x; oy = box.y;
        handle.setPointerCapture(e.pointerId);
      });
      handle.addEventListener('pointermove', e => {
        if (!active) return;
        box.x = ox + (e.clientX - sx);
        box.y = oy + (e.clientY - sy);
        layout();
      });
      const end = () => { active = false; };
      handle.addEventListener('pointerup', end);
      handle.addEventListener('pointercancel', end);
    }

    function resizeFrom(grip) {
      let sx, sy, ow, oh, active = false;
      grip.addEventListener('pointerdown', e => {
        if (fullscreen) return;
        active = true; sx = e.clientX; sy = e.clientY;
        ow = panel.offsetWidth; oh = panel.offsetHeight;
        grip.setPointerCapture(e.pointerId);
        e.stopPropagation();
      });
      grip.addEventListener('pointermove', e => {
        if (!active) return;
        box.w = ow + (e.clientX - sx);
        box.h = oh + (e.clientY - sy);
        layout();
      });
      const end = () => { active = false; };
      grip.addEventListener('pointerup', end);
      grip.addEventListener('pointercancel', end);
    }

    function resizeBy(factor) {
      fullscreen = false;
      box.w = Math.round(box.w * factor);
      box.h = Math.round(box.h * factor);
      layout();
    }

    function defaultBox() {
      const w = Math.round(Math.min(760, window.innerWidth * 0.5));
      const h = Math.round(window.innerHeight * 0.8);
      box = {
        w, h,
        x: Math.round((window.innerWidth - w) / 2),
        y: Math.round((window.innerHeight - h) / 2),
      };
    }

    function show() {
      ensurePanel();
      if (!box.w) defaultBox();
      panel.style.display = 'flex';
      requestAnimationFrame(layout);
    }

    function hide() {
      if (panel) panel.style.display = 'none';
    }

    async function paint(text, path) {
      const project = ctx.actions.getActiveProject();
      if (!panel || panel.style.display === 'none' || !project) return;
      try {
        pendingScroll = frame.contentWindow ? frame.contentWindow.scrollY || 0 : 0;
        const body = await __mdRender(project.handle, path, text);
        frame.srcdoc = __mdDocument(path, body);
        if (titleEl) titleEl.textContent = `Vista previa · ${path}`;
      } catch (err) {
        console.error(err);
        ctx.actions.setStatus(`Error en la vista previa: ${err.message}`, true);
      }
    }

    async function openPreview() {
      const project = ctx.actions.getActiveProject();
      if (!project) {
        ctx.actions.setStatus('Abrí un proyecto primero', true);
        return;
      }
      const tab = currentMdTab();
      if (!tab) {
        ctx.actions.setStatus('Abre un archivo .md para verlo', true);
        return;
      }

      show();
      currentPath = tab.path;
      pendingScroll = 0;
      await paint(tab.model.getValue(), tab.path);
      ctx.actions.setStatus(`Vista previa Markdown: ${tab.path}`);
    }

    ctx.ui.addToolbarItem({
      id: 'mdlover-btn',
      title: 'Vista previa de Markdown',
      icon: 'file-text',
      onClick: openPreview,
    });

    // Actualiza mientras escribes (con pausa de 400 ms)
    ctx.on('model:change', (tab) => {
      if (!panel || panel.style.display === 'none' || !currentPath || tab.path !== currentPath) return;
      clearTimeout(timer);
      timer = setTimeout(() => paint(tab.model.getValue(), tab.path), 400);
    });

    ctx.cleanup(() => {
      clearTimeout(timer);
      if (panel) panel.remove();
      panel = null;
      body = null;
      frame = null;
    });
  },
});

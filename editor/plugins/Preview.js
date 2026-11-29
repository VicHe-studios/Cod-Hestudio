/* =========================================================
   Plugin: Preview
   Muestra la página HTML del proyecto en una capa dentro de
   la misma app (sin popups, funciona en la APK y en el navegador).
   CSS, JS e imágenes locales se incrustan para que se vea
   completa. Se actualiza sola cada vez que guardas.
   ========================================================= */

const __pvTagRe = /<script\b[^>]*\ssrc=["'][^"']+["'][^>]*>\s*<\/script>|<link\b[^>]*>|<img\b[^>]*>/gi;

function __pvIsLocal(url) {
  return !/^(https?:|data:|blob:|\/\/|#|mailto:|javascript:)/i.test(url);
}

function __pvJoin(baseDir, rel) {
  const parts = [...(baseDir ? baseDir.split('/') : []), ...rel.split('/')];
  const out = [];
  for (const p of parts) {
    if (!p || p === '.') continue;
    if (p === '..') out.pop();
    else out.push(p);
  }
  return out.join('/');
}

function __pvDir(path) {
  return path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
}

async function __pvResolveFile(root, path) {
  const parts = path.split('/').filter(Boolean);
  if (parts.length === 0) return null;
  let dir = root;
  for (let i = 0; i < parts.length - 1; i++) {
    try { dir = await dir.getDirectoryHandle(parts[i]); }
    catch { return null; }
  }
  try { return await dir.getFileHandle(parts[parts.length - 1]); }
  catch { return null; }
}

function __pvReadDataURL(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

async function __pvBuild(root, html, pagePath) {
  const baseDir = __pvDir(pagePath);
  let out = '';
  let last = 0;

  for (const m of html.matchAll(__pvTagRe)) {
    const full = m[0];
    out += html.slice(last, m.index);
    last = m.index + full.length;

    const attr = full.match(/\s(href|src)=["']([^"']+)["']/i);
    const rawUrl = attr ? attr[2] : '';
    const cleanUrl = rawUrl.split(/[?#]/)[0];

    if (!cleanUrl || !__pvIsLocal(cleanUrl)) { out += full; continue; }

    const isRoot = cleanUrl.startsWith('/');
    const path = __pvJoin(isRoot ? '' : baseDir, cleanUrl.replace(/^\/+/, ''));
    const handle = await __pvResolveFile(root, path);
    if (!handle) { out += full; continue; }

    const file = await handle.getFile();

    if (full.startsWith('<script')) {
      const type = full.match(/\stype=["']([^"']+)["']/i);
      out += `<script${type ? ` type="${type[1]}"` : ''}>\n${await file.text()}\n</script>`;
    } else if (full.startsWith('<link')) {
      if (/rel=["']?stylesheet/i.test(full)) {
        out += `<style>\n${await file.text()}\n</style>`;
      } else {
        out += full;
      }
    } else {
      const dataUrl = await __pvReadDataURL(file);
      out += full.replace(rawUrl, dataUrl);
    }
  }

  out += html.slice(last);
  return out;
}

CodHestudio.register({
  id: 'preview',
  name: 'Preview',
  icon: 'app-window',
  description: 'Vista previa flotante con formatos 16:9, 9:16 y 1:1. Se mueve, se redimensiona y el contenido se escala para verse completo.',
  version: '1.4.1',

  activate(ctx) {
    // Formatos: el lienzo tiene la proporción real, así la página se renderiza en vertical u horizontal de verdad
    const RATIOS = {
      '16:9': { dw: 1280, dh: 720,  name: 'YouTube (horizontal 16:9)' },
      '9:16': { dw: 720,  dh: 1280, name: 'TikTok / Reels (vertical 9:16)' },
      '1:1':  { dw: 1000, dh: 1000, name: 'Instagram (cuadrado 1:1)' },
    };
    const TITLE_H = 42;
    // Ancho mínimo: suficiente para que quepan todos los botones de la barra
    const MIN_W = 480;
    const MIN_H = 240;

    let panel = null;
    let body = null;
    let frame = null;
    let titleEl = null;
    let ratioBtns = {};
    let currentPage = null;
    let fullscreen = false;
    let ratio = '16:9';
    let navStack = [];
    let backBtn = null;
    let box = { x: 0, y: 0, w: 0, h: 0 };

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

    function markRatio() {
      for (const [key, b] of Object.entries(ratioBtns)) {
        const on = key === ratio;
        b.style.background = on ? '#7F56D9' : '#1F242F';
        b.style.borderColor = on ? '#9B8AFB' : '#475467';
      }
    }

    // Mayor tamaño posible con la proporción del formato, dentro de un área
    function fit(availW, availH) {
      const r = RATIOS[ratio].dw / RATIOS[ratio].dh;
      let w = Math.max(availW, MIN_W);
      let h = w / r;
      if (h > availH) { h = availH; w = h * r; }
      return { w: Math.floor(w), h: Math.floor(h) };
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

      const { dw, dh } = RATIOS[ratio];

      if (fullscreen) {
        Object.assign(panel.style, { left: '0px', top: '0px', width: '100%', height: '100%', borderRadius: '0' });
      } else {
        clamp();
        const f = fit(box.w, box.h - TITLE_H);
        Object.assign(panel.style, {
          left: box.x + 'px', top: box.y + 'px',
          width: f.w + 'px', height: (f.h + TITLE_H) + 'px', borderRadius: '12px'
        });
      }

      // Escala el lienzo para que quepa completo en el cuerpo de la ventana
      const bw = body.clientWidth;
      const bh = body.clientHeight;
      const s = Math.min(bw / dw, bh / dh);
      frame.style.width = dw + 'px';
      frame.style.height = dh + 'px';
      frame.style.transform = `scale(${s})`;
      frame.style.left = ((bw - dw * s) / 2) + 'px';
      frame.style.top = ((bh - dh * s) / 2) + 'px';
      markRatio();
    }

    function ensurePanel() {
      if (panel) return;

      panel = document.createElement('div');
      panel.id = 'preview-panel';
      panel.style.cssText = [
        'position:fixed', 'z-index:2000', 'display:none', 'flex-direction:column',
        'background:#0C111D', 'border:1px solid #475467', 'overflow:hidden',
        'box-shadow:0 12px 40px rgba(0,0,0,0.45)', 'box-sizing:border-box'
      ].join(';');

      const title = document.createElement('div');
      title.style.cssText = [
        'height:' + TITLE_H + 'px', 'flex-shrink:0', 'display:flex', 'align-items:center',
        'gap:6px', 'padding:0 8px', 'background:#161B26', 'border-bottom:1px solid #333741', 'overflow-x:auto', 'scrollbar-width:none',
        'color:#F5F5F6', 'font:600 13px Inter,system-ui,sans-serif', 'cursor:move',
        'user-select:none', 'touch-action:none', 'min-width:0'
      ].join(';');

      titleEl = document.createElement('span');
      titleEl.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding-left:4px';
      titleEl.textContent = 'Vista previa';

      // Formatos: YouTube, TikTok/Reels, Instagram
      const ratioGroup = document.createElement('div');
      ratioGroup.style.cssText = 'display:flex;gap:4px;flex-shrink:0';
      for (const key of Object.keys(RATIOS)) {
        const b = button(key, RATIOS[key].name, () => setRatio(key));
        ratioBtns[key] = b;
        ratioGroup.appendChild(b);
      }

      backBtn = button('←', 'Página anterior', goBack);
      backBtn.style.display = 'none';

      const zoomOut = button('−', 'Ventana más pequeña', () => resizeBy(0.85));
      const zoomIn = button('+', 'Ventana más grande', () => resizeBy(1.15));
      const full = button('⛶', 'Pantalla completa', () => { fullscreen = !fullscreen; layout(); });
      const close = button('Cerrar', 'Cerrar vista previa', hide);

      title.append(backBtn, titleEl, ratioGroup, zoomOut, zoomIn, full, close);
      drag(title);

      body = document.createElement('div');
      body.style.cssText = 'flex:1;position:relative;overflow:hidden;background:#0C111D;min-height:0';

      frame = document.createElement('iframe');
      frame.setAttribute('title', 'Vista previa');
      // Cada vez que cargue una página, conecta sus enlaces a las páginas del proyecto
      frame.addEventListener('load', attachLinks);
      window.addEventListener('message', e => {
        if (!frame || e.source !== frame.contentWindow || !e.data || !e.data.__pvNav) return;
        const raw = e.data.__pvNav.replace(/^["']|["']$/g, '');
        if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('//')) {
          ctx.actions.setStatus('Los enlaces externos no se abren en la vista previa', true);
          return;
        }
        go(resolveHref(currentPage, raw), true);
      });
      frame.style.cssText = [
        'position:absolute', 'top:0', 'left:0', 'border:0', 'background:#fff',
        'transform-origin:0 0'
      ].join(';');

      // Esquina inferior derecha: redimensionar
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

      if (window.ResizeObserver) new ResizeObserver(layout).observe(body);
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

    // Cambia el formato conservando el área actual, para que no pegue un salto de tamaño
    function setRatio(key) {
      if (key === ratio) return;
      const r = RATIOS[key].dw / RATIOS[key].dh;
      const area = panel.offsetWidth * (panel.offsetHeight - TITLE_H);
      const h = Math.sqrt(area / r);
      ratio = key;
      fullscreen = false;
      box.w = Math.round(h * r);
      box.h = Math.round(h) + TITLE_H;
      layout();
    }

    function defaultBox() {
      const h = Math.round(window.innerHeight * 0.75);
      const w = Math.round(h * RATIOS[ratio].dw / RATIOS[ratio].dh);
      box = {
        w, h: h + TITLE_H,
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

    // Convierte un enlace relativo en una ruta dentro del proyecto
    function resolveHref(from, href) {
      const clean = href.split('#')[0].split('?')[0];
      const parts = clean.startsWith('/') ? [] : from.split('/').slice(0, -1);
      for (const seg of clean.replace(/^\/+/, '').split('/')) {
        if (!seg || seg === '.') continue;
        if (seg === '..') parts.pop();
        else parts.push(seg);
      }
      return decodeURIComponent(parts.join('/'));
    }

    function updateBack() {
      if (backBtn) backBtn.style.display = navStack.length ? 'inline-flex' : 'none';
    }

    async function go(path, remember) {
      const project = ctx.actions.getActiveProject();
      if (!project) return;
      try {
        await render(project, path);
        if (remember && currentPage) navStack.push(currentPage);
        currentPage = path;
        updateBack();
        ctx.actions.setStatus(`Vista previa: ${path}`);
      } catch (err) {
        console.error(err);
        ctx.actions.setStatus(`No se pudo abrir ${path}: ${err.message}`, true);
      }
    }

    function goBack() {
      const prev = navStack.pop();
      if (prev) go(prev, false);
      updateBack();
    }

    // Intercepta los clics en enlaces del HTML para navegar entre páginas del proyecto
    function attachLinks() {
      const doc = frame && frame.contentDocument;
      if (!doc || doc.__pvLinks) return;
      doc.__pvLinks = true;

      doc.addEventListener('click', e => {
        const a = e.target.closest && e.target.closest('a[href]');
        if (!a) return;
        const href = a.getAttribute('href');
        if (!href || href.startsWith('#')) return;

        e.preventDefault();

        if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) {
          ctx.actions.setStatus('Los enlaces externos no se abren en la vista previa', true);
          return;
        }

        const target = resolveHref(currentPage, href);
        if (!/\.html?$/i.test(target)) {
          ctx.actions.setStatus('Solo se navega entre páginas HTML del proyecto', true);
          return;
        }
        go(target, true);
      }, true);
    }

    // Los scripts del proyecto a veces navegan con window.location (p. ej. tras iniciar sesión).
    // En la vista previa esas llamadas se reenvían al plugin para cargar la página del proyecto.
    function navShim(html) {
      const shim = '<script>window.__pvGo=function(u){parent.postMessage({__pvNav:String(u)},"*")};</script>';
      let out = html.replace(/(?:window\.)?location(?:\.href)?\s*=(?!=)\s*([^;\n]+)/g, 'window.__pvGo($1)');
      out = out.replace(/(?:window\.)?location\.(?:replace|assign)\(([^)]*)\)/g, 'window.__pvGo($1)');
      return /<head[^>]*>/i.test(out)
        ? out.replace(/<head[^>]*>/i, m => m + shim)
        : shim + out;
    }

    async function render(project, pagePath) {
      const handle = await __pvResolveFile(project.handle, pagePath);
      if (!handle) throw new Error(`No se encuentra ${pagePath}`);
      const html = await (await handle.getFile()).text();
      const built = await __pvBuild(project.handle, html, pagePath);
      frame.srcdoc = navShim(built);
      if (titleEl) titleEl.textContent = `Vista previa · ${pagePath}`;
    }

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

      currentPage = pagePath;
      navStack = [];
      updateBack();
      show();
      try {
        await render(project, pagePath);
        ctx.actions.setStatus(`Vista previa: ${pagePath}`);
      } catch (err) {
        console.error(err);
        ctx.actions.setStatus(`Error en la vista previa: ${err.message}`, true);
      }
    }

    const actionsBox = document.querySelector('.statusbar-actions');
    const previewBtn = document.createElement('button');
    previewBtn.type = 'button';
    previewBtn.id = 'preview-btn';
    previewBtn.className = 'statusbar-btn';
    previewBtn.title = 'Vista previa del proyecto';
    previewBtn.innerHTML = '<i data-lucide="play"></i><span class="statusbar-btn-label">Preview</span>';
    previewBtn.addEventListener('click', openPreview);
    if (actionsBox) actionsBox.insertBefore(previewBtn, actionsBox.firstChild);
    if (window.lucide) lucide.createIcons();

    ctx.on('file:save', async () => {
      if (!panel || panel.style.display === 'none' || !currentPage) return;
      const project = ctx.actions.getActiveProject();
      if (!project) return;
      try { await render(project, currentPage); }
      catch (err) { console.error(err); }
    });

    ctx.cleanup(() => {
      previewBtn.remove();
      if (panel) panel.remove();
      panel = null;
      body = null;
      frame = null;
      ratioBtns = {};
    });
  },
});

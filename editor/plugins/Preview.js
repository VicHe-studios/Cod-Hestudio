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
  description: 'Muestra el proyecto en una vista previa dentro de la app y la actualiza al guardar.',
  version: '1.1.0',

  activate(ctx) {
    let overlay = null;
    let frame = null;
    let currentPage = null;

    function pickPage(project) {
      const tab = ctx.actions.getActiveTab();
      if (tab && /\.html?$/i.test(tab.path)) return tab.path;

      const index = project.tree.find(n => n.kind === 'file' && n.name.toLowerCase() === 'index.html');
      if (index) return index.path;

      const firstHtml = project.tree.find(n => n.kind === 'file' && /\.html?$/i.test(n.name));
      return firstHtml ? firstHtml.path : null;
    }

    function ensureOverlay() {
      if (overlay) return;

      overlay = document.createElement('div');
      overlay.id = 'preview-overlay';
      overlay.style.cssText = [
        'position:fixed', 'inset:0', 'z-index:2000',
        'display:none', 'flex-direction:column',
        'background:#0C111D'
      ].join(';');

      const bar = document.createElement('div');
      bar.style.cssText = [
        'display:flex', 'align-items:center', 'gap:10px',
        'padding:8px 12px', 'background:#161B26',
        'border-bottom:1px solid #333741', 'color:#F5F5F6',
        'font:600 13px Inter,system-ui,sans-serif', 'flex-shrink:0'
      ].join(';');

      const title = document.createElement('span');
      title.id = 'preview-title';
      title.style.cssText = 'flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
      title.textContent = 'Vista previa';

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.textContent = 'Cerrar';
      closeBtn.style.cssText = [
        'padding:7px 14px', 'border-radius:8px', 'border:1px solid #475467',
        'background:#1F242F', 'color:#F5F5F6', 'font:500 13px Inter,system-ui,sans-serif',
        'cursor:pointer'
      ].join(';');
      closeBtn.addEventListener('click', hide);

      bar.append(title, closeBtn);

      frame = document.createElement('iframe');
      frame.setAttribute('title', 'Vista previa');
      frame.style.cssText = 'flex:1;width:100%;border:0;background:#fff';

      overlay.append(bar, frame);
      document.body.appendChild(overlay);
    }

    function show() {
      ensureOverlay();
      overlay.style.display = 'flex';
    }

    function hide() {
      if (overlay) overlay.style.display = 'none';
    }

    async function render(project, pagePath) {
      const handle = await __pvResolveFile(project.handle, pagePath);
      if (!handle) throw new Error(`No se encuentra ${pagePath}`);
      const html = await (await handle.getFile()).text();
      const built = await __pvBuild(project.handle, html, pagePath);
      frame.srcdoc = built;
      const t = document.getElementById('preview-title');
      if (t) t.textContent = `Vista previa · ${pagePath}`;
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
      show();
      try {
        await render(project, pagePath);
        ctx.actions.setStatus(`Vista previa: ${pagePath}`);
      } catch (err) {
        console.error(err);
        ctx.actions.setStatus(`Error en la vista previa: ${err.message}`, true);
      }
    }

    // Botón de vista previa, primero en el grupo de la barra inferior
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

    // Al guardar, se refresca solo si la vista previa está abierta
    ctx.on('file:save', async () => {
      if (!overlay || overlay.style.display === 'none' || !currentPage) return;
      const project = ctx.actions.getActiveProject();
      if (!project) return;
      try { await render(project, currentPage); }
      catch (err) { console.error(err); }
    });

    ctx.cleanup(() => {
      previewBtn.remove();
      if (overlay) overlay.remove();
      overlay = null;
      frame = null;
    });
  },
});

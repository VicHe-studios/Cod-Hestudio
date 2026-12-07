/* =========================================================
   Plugin: Moving Truck (v1.2.0)
   Mover archivos/carpetas entre carpetas del proyecto.
   Diálogo con modo VISUAL (navegar) y TEXTO (escribir ruta).
   Usa FileSystemHandle.move() si existe; si no, copia + borrado.
   ========================================================= */

/* ... pegá acá el helper compartido de arriba ... */

async function __mtFindChild(dir, name) {
  try { return { kind: 'file', handle: await dir.getFileHandle(name) }; } catch {}
  try { return { kind: 'directory', handle: await dir.getDirectoryHandle(name) }; } catch {}
  return null;
}

async function __mtResolve(root, path) {
  if (!path) return { parent: null, name: '', kind: 'directory', handle: root };
  const parts = path.split('/').filter(Boolean);
  if (parts.some(p => p === '.' || p === '..')) return null;
  let dir = root;
  for (let i = 0; i < parts.length - 1; i++) {
    try { dir = await dir.getDirectoryHandle(parts[i]); } catch { return null; }
  }
  const name = parts[parts.length - 1];
  const child = await __mtFindChild(dir, name);
  return child ? { parent: dir, name, kind: child.kind, handle: child.handle } : null;
}

async function __mtCopyFile(srcHandle, destDir, name) {
  const file = await srcHandle.getFile();
  const destHandle = await destDir.getFileHandle(name, { create: true });
  const w = await destHandle.createWritable();
  try { await w.write(file); } finally { await w.close(); }
}

async function __mtCopyDirectory(srcHandle, destDir, name) {
  const newDir = await destDir.getDirectoryHandle(name, { create: true });
  for await (const [childName, childHandle] of srcHandle.entries()) {
    if (childHandle.kind === 'file') await __mtCopyFile(childHandle, newDir, childName);
    else await __mtCopyDirectory(childHandle, newDir, childName);
  }
}

async function __mtMoveHandle(srcHandle, srcParent, srcName, destParent, destName) {
  if (typeof srcHandle.move === 'function') {
    try {
      if (srcParent === destParent) await srcHandle.move(destName);
      else await srcHandle.move(destParent, destName);
      return;
    } catch (e) {
      console.warn('[movingtruck] move() falló, usando copia + borrado:', e);
    }
  }
  let copied = false;
  try {
    if (srcHandle.kind === 'file') await __mtCopyFile(srcHandle, destParent, destName);
    else await __mtCopyDirectory(srcHandle, destParent, destName);
    copied = true;
    await srcParent.removeEntry(srcName, { recursive: true });
  } catch (err) {
    if (copied) { try { await destParent.removeEntry(destName, { recursive: true }); } catch (_) {} }
    throw err;
  }
}

async function __mtMove(ctx, node) {
  const project = ctx.actions.getActiveProject();
  if (!project) return;

  const currentParent = node.path.includes('/')
    ? node.path.slice(0, node.path.lastIndexOf('/'))
    : '';

  // Diálogo unificado: Visual + Texto
  const result = await window.__codEntryDialog(ctx, {
    title: `Mover "${node.name}"`,
    okLabel: 'Mover',
    initialName: node.name,
    initialFolder: currentParent,
    excludePath: node.kind === 'directory' ? node.path : null,
    allowFolderChange: true,
  });
  if (!result) return;

  const dest = result.parent;
  const newName = result.name;
  if (dest === currentParent && newName === node.name) return;

  const destPath = dest ? `${dest}/${newName}` : newName;
  if (ctx.actions.findNodeByPath(destPath)) {
    ctx.actions.setStatus(`Ya existe "${destPath}" en el destino`, true);
    return;
  }

  const src = await __mtResolve(project.handle, node.path);
  const destEntry = await __mtResolve(project.handle, dest);
  if (!src) { ctx.actions.setStatus(`No existe: ${node.path}`, true); return; }
  if (!destEntry || destEntry.kind !== 'directory') {
    ctx.actions.setStatus(`La carpeta destino no existe: ${dest}`, true);
    return;
  }

  const affected = ctx.actions.getOpenTabs()
    .filter(t => t.path === node.path || t.path.startsWith(node.path + '/'));
  if (affected.some(t => t.dirty)) {
    ctx.actions.setStatus('Hay cambios sin guardar en esa ruta. Guárdalos o ciérralos primero', true);
    return;
  }
  affected.forEach(t => ctx.actions.closeTab(t.path));

  try {
    await __mtMoveHandle(src.handle, src.parent, src.name, destEntry.handle, newName);
    await ctx.actions.refreshFileTree();
    ctx.actions.setStatus(`Movido: ${node.path} → ${destPath}`);
  } catch (err) {
    console.error(err);
    ctx.actions.setStatus(`Error al mover: ${err.message}`, true);
  }
}

CodHestudio.register({
  id: 'movingtruck',
  name: 'Moving Truck',
  icon: 'truck',
  description: 'Botón de mover en cada archivo o carpeta (modo visual o texto).',
  version: '1.2.0',

  activate(ctx) {
    ctx.on('tree:item', (li, node, actions) => {
      if (actions.querySelector(`[data-plugin="${ctx.id}"]`)) return;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tree-action-btn';
      btn.dataset.plugin = ctx.id;
      btn.title = `Mover ${node.name}`;
      btn.innerHTML = '<i data-lucide="truck"></i>';
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        __mtMove(ctx, node);
      });
      actions.appendChild(btn);
    });

    ctx.cleanup(() => {
      document.querySelectorAll(`.tree-action-btn[data-plugin="${ctx.id}"]`).forEach(b => b.remove());
    });

    ctx.actions.refreshFileTree();
  },
});
/* =========================================================
   Plugin: Moving Truck (v1.1.0)
   - Usa FileSystemHandle.move() si está disponible.
   - Fallback universal: copia + borrado (funciona en cualquier
     navegador que soporte File System Access API).
   ========================================================= */

async function __mtFindChild(dir, name) {
  try {
    const handle = await dir.getFileHandle(name);
    return { kind: 'file', handle };
  } catch {}
  try {
    const handle = await dir.getDirectoryHandle(name);
    return { kind: 'directory', handle };
  } catch {}
  return null;
}

async function __mtResolve(root, path) {
  if (!path) return { parent: null, name: '', kind: 'directory', handle: root };
  const parts = path.split('/').filter(Boolean);
  if (parts.some(p => p === '.' || p === '..')) return null;

  let dir = root;
  for (let i = 0; i < parts.length - 1; i++) {
    try { dir = await dir.getDirectoryHandle(parts[i]); }
    catch { return null; }
  }

  const name = parts[parts.length - 1];
  const child = await __mtFindChild(dir, name);
  if (!child) return null;
  return { parent: dir, name, kind: child.kind, handle: child.handle };
}

/* ---------- Fallback: copia + borrado ---------- */

async function __mtCopyFile(srcHandle, destDir, name) {
  const file = await srcHandle.getFile();
  const destHandle = await destDir.getFileHandle(name, { create: true });
  const w = await destHandle.createWritable();
  try {
    await w.write(file);
  } finally {
    await w.close();
  }
}

async function __mtCopyDirectory(srcHandle, destDir, name) {
  const newDir = await destDir.getDirectoryHandle(name, { create: true });
  for await (const [childName, childHandle] of srcHandle.entries()) {
    if (childHandle.kind === 'file') {
      await __mtCopyFile(childHandle, newDir, childName);
    } else {
      await __mtCopyDirectory(childHandle, newDir, childName);
    }
  }
}

async function __mtMoveHandle(srcHandle, srcParent, srcName, destParent, destName) {
  // Camino rápido: move() nativo si existe
  if (typeof srcHandle.move === 'function') {
    try {
      if (srcParent === destParent) {
        await srcHandle.move(destName);
      } else {
        await srcHandle.move(destParent, destName);
      }
      return;
    } catch (e) {
      // move() existe pero falló (Chromium viejo, carpeta cross-dir, etc.)
      console.warn('[movingtruck] move() nativo falló, usando copia + borrado:', e);
    }
  }

  // Fallback: copiar y luego borrar el original
  let copied = false;
  try {
    if (srcHandle.kind === 'file') {
      await __mtCopyFile(srcHandle, destParent, destName);
    } else {
      await __mtCopyDirectory(srcHandle, destParent, destName);
    }
    copied = true;
    await srcParent.removeEntry(srcName, { recursive: true });
  } catch (err) {
    if (copied) {
      try { await destParent.removeEntry(destName, { recursive: true }); } catch (_) {}
    }
    throw err;
  }
}

/* ---------- Acción principal ---------- */

async function __mtMove(ctx, node) {
  const project = ctx.actions.getActiveProject();
  if (!project) return;
  if (!window.CodDialog) {
    ctx.actions.setStatus('Falta CodDialog.js en jsplugins.js', true);
    return;
  }

  const currentParent = node.path.includes('/')
    ? node.path.slice(0, node.path.lastIndexOf('/'))
    : '';

  const result = await window.CodDialog.createEntry(ctx, {
    title: `Mover "${node.name}"`,
    desc: 'Elige la carpeta de destino. Puedes cambiar el nombre si quieres.',
    nameLabel: 'Nombre',
    namePlaceholder: node.name,
    defaultName: node.name,
    defaultFolder: currentParent,
    currentPath: node.path,
    excludePath: node.kind === 'directory' ? node.path : null,
    okLabel: 'Mover',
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
  description: 'Botón de mover en cada archivo o carpeta del árbol.',
  version: '1.1.0',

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
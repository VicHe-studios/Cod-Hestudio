/* =========================================================
   Plugin: Archive (v1.4.0)
   Crea archivos vacíos dentro del proyecto activo, al estilo
   de VS Code: escribes la ruta completa, por ejemplo
   "Album/hola.json". Las carpetas intermedias deben existir;
   si no existen, avisa y no crea nada.
   Usa ctx.ui.prompt y ctx.actions.createFile de la app.
   ========================================================= */

CodHestudio.register({
  id: 'archive',
  name: 'Archive',
  icon: 'file-plus',
  description: 'Crea archivos nuevos en el proyecto. Admite rutas como carpeta/archivo.ext',
  version: '1.4.0',

  activate(ctx) {
    // Navega por los handles sin crear nada. Devuelve null si alguna carpeta no existe.
    async function resolveDir(root, parts) {
      let dir = root;
      for (const p of parts) {
        try { dir = await dir.getDirectoryHandle(p); }
        catch (e) { if (e.name === 'NotFoundError') return null; throw e; }
      }
      return dir;
    }

    // true si ya hay un archivo o carpeta con ese nombre en disco
    async function entryExists(dir, name) {
      try { await dir.getFileHandle(name); return true; }
      catch (e) { if (e.name !== 'NotFoundError') return true; }
      try { await dir.getDirectoryHandle(name); return true; }
      catch (e) { return e.name !== 'NotFoundError'; }
    }

    ctx.ui.addToolbarItem({
      id: 'archive-btn',
      title: 'Crear archivo',
      icon: 'file-plus',
      onClick: async () => {
        const project = ctx.actions.getActiveProject();
        if (!project) {
          ctx.actions.setStatus('Abrí un proyecto primero', true);
          return;
        }

        // Prellena la carpeta del archivo activo, como VS Code
        const tab = ctx.actions.getActiveTab();
        const folder = tab && tab.path.includes('/')
          ? tab.path.slice(0, tab.path.lastIndexOf('/')) + '/'
          : '';

        const input = await ctx.ui.prompt({
          title: 'Nuevo archivo',
          desc: 'Escribe la ruta completa, como Album/hola.json. Las carpetas deben existir.',
          placeholder: 'index.html o carpeta/archivo.json',
          defaultValue: folder,
        });
        if (!input) return;

        const segs = input.split('/').map(s => s.trim());
        if (input.includes('\\') || segs.some(s => !s || s === '.' || s === '..')) {
          ctx.actions.setStatus('Ruta inválida: no uses \\, partes vacías ni "." / ".."', true);
          return;
        }

        const name = segs.pop();
        const parentPath = segs.join('/');
        const full = [...segs, name].join('/');

        try {
          const dir = await resolveDir(project.handle, segs);
          if (!dir) {
            ctx.actions.setStatus(`La carpeta "${parentPath}" no existe`, true);
            return;
          }
          if (await entryExists(dir, name)) {
            ctx.actions.setStatus(`Ya existe "${full}"`, true);
            return;
          }

          await ctx.actions.createFile(parentPath, name, '');
          const node = ctx.actions.findNodeByPath(full);
          if (node) ctx.actions.openFile(node);
          ctx.actions.setStatus(`Archivo "${full}" creado`);
        } catch (err) {
          console.error(err);
          ctx.actions.setStatus(`Error: ${err.message}`, true);
        }
      },
    });
  },
});

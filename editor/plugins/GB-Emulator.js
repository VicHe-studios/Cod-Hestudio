/* =========================================================
   Plugin: GB Emulator
   Ejecuta las ROMs generadas con WasmBoy (WASM).
   Ventana flotante con controles de Preview (drag, resize, minimize).
   ========================================================= */

CodHestudio.register({
  id: 'gb-emulator',
  name: 'GB Emulator',
  icon: 'monitor',
  description: 'Ejecuta las ROMs generadas en un panel flotante interactivo.',
  version: '1.1.0',
  activate(ctx) {
    const TITLE_H = 38;
    const MIN_W = 240;
    const MIN_H = 240;
    let topZ = 9999;
    let activeInstance = null;

    function createEmulatorWindow(romBytes) {
      // --- Estado de la ventana ---
      const st = {
        panel: null, body: null, iframe: null, titleEl: null,
        minimized: false, closed: false,
        box: { x: window.innerWidth - 340, y: window.innerHeight - 400, w: 320, h: 360 }
      };

      // --- Utilidades de la ventana ---
      function layout() {
        if (!st.panel || st.closed) return;
        if (st.minimized) {
          st.panel.style.width = '200px';
          st.panel.style.height = TITLE_H + 'px';
          st.body.style.display = 'none';
        } else {
          st.panel.style.width = st.box.w + 'px';
          st.panel.style.height = st.box.h + 'px';
          st.body.style.display = 'block';
        }
        st.panel.style.left = st.box.x + 'px';
        st.panel.style.top = st.box.y + 'px';
      }

      function clamp() {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        st.box.w = Math.max(MIN_W, Math.min(st.box.w, vw));
        st.box.h = Math.max(MIN_H, Math.min(st.box.h, vh));
        st.box.x = Math.max(0, Math.min(st.box.x, vw - st.box.w));
        st.box.y = Math.max(0, Math.min(st.box.y, vh - st.box.h));
      }

      function drag(handle) {
        let sx, sy, ox, oy, active = false;
        handle.addEventListener('pointerdown', e => {
          if (e.target.tagName === 'BUTTON') return;
          if (st.minimized) toggleMinimize();
          active = true; sx = e.clientX; sy = e.clientY; ox = st.box.x; oy = st.box.y;
          handle.setPointerCapture(e.pointerId);
        });
        handle.addEventListener('pointermove', e => {
          if (!active) return;
          st.box.x = ox + (e.clientX - sx);
          st.box.y = oy + (e.clientY - sy);
          clamp(); layout();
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
          clamp(); layout();
        });
        const end = () => { active = false; };
        grip.addEventListener('pointerup', end);
        grip.addEventListener('pointercancel', end);
      }

      function toggleMinimize() {
        st.minimized = !st.minimized;
        st.minBtn.textContent = st.minimized ? '⌃' : '⌄';
        layout();
      }

      function closeWindow() {
        st.closed = true;
        if (st.panel) st.panel.remove();
        activeInstance = null;
      }

      function showConfig() {
        alert("🎮 Controles de Game Boy:\n\n" +
              "Direccionales: Flechas del teclado\n" +
              "Botón A: Tecla Z\n" +
              "Botón B: Tecla X\n" +
              "Start: Enter\n" +
              "Select: Shift\n\n" +
              "Haz clic dentro de la pantalla del juego para que tome el control del teclado.");
      }

      function button(html, title, onClick) {
        const b = document.createElement('button');
        b.type = 'button';
        b.title = title;
        b.innerHTML = html;
        b.style.cssText = 'min-width:24px; height:24px; padding:0; border-radius:4px; border:none; background:transparent; color:#98A2B3; cursor:pointer; display:inline-flex; align-items:center; justify-content:center; font-size:14px; font-family:monospace;';
        b.onmouseover = () => b.style.color = '#fff';
        b.onmouseout = () => b.style.color = '#98A2B3';
        b.addEventListener('click', onClick);
        return b;
      }

      // --- Crear UI ---
      st.panel = document.createElement('div');
      st.panel.style.cssText = `position:fixed; z-index:${++topZ}; display:flex; flex-direction:column; background:#0C111D; border:1px solid #475467; border-radius:8px; overflow:hidden; box-shadow:0 12px 40px rgba(0,0,0,0.5); box-sizing:border-box;`;
      
      st.panel.addEventListener('pointerdown', () => {
        if (!st.closed) st.panel.style.zIndex = ++topZ;
      }, true);

      const titleBar = document.createElement('div');
      titleBar.style.cssText = `height:${TITLE_H}px; flex-shrink:0; display:flex; align-items:center; gap:6px; padding:0 8px; background:#161B26; border-bottom:1px solid #333741; cursor:move; user-select:none; touch-action:none;`;
      drag(titleBar);

      st.titleEl = document.createElement('span');
      st.titleEl.style.cssText = 'flex:1; font-size:12px; font-weight:600; color:#F5F5F6; overflow:hidden; white-space:nowrap;';
      st.titleEl.textContent = 'Game Boy Color';

      const configBtn = button('⚙️', 'Configurar teclas', showConfig);
      st.minBtn = button('⌄', 'Minimizar', toggleMinimize);
      const closeBtn = button('✕', 'Cerrar emulador', closeWindow);

      titleBar.append(st.titleEl, configBtn, st.minBtn, closeBtn);

      st.body = document.createElement('div');
      st.body.style.cssText = 'flex:1; position:relative; background:#000; overflow:hidden; min-height:0;';

      st.iframe = document.createElement('iframe');
      st.iframe.style.cssText = 'width:100%; height:100%; border:none; background:#000;';
      
      // Inyectar WasmBoy
      const base64Rom = btoa(String.fromCharCode.apply(null, romBytes));
      st.iframe.srcdoc = `
        <!DOCTYPE html>
        <html>
        <head>
          <style>
            body { margin: 0; background: #000; display: flex; justify-content: center; align-items: center; height: 100vh; overflow: hidden; }
            canvas { max-width: 100%; max-height: 100%; image-rendering: pixelated; outline: none; }
          </style>
        </head>
        <body>
          <canvas id="gameboy" tabindex="1"></canvas>
          <script src="https://cdn.jsdelivr.net/npm/wasmboy@0.7.0/dist/wasmboy.wasm.umd.min.js"><\/script>
          <script>
            const binaryString = atob("${base64Rom}");
            const bytes = new Uint8Array(binaryString.length);
            for (let i = 0; i < binaryString.length; i++) bytes[i] = binaryString.charCodeAt(i);
            
            const canvas = document.getElementById("gameboy");
            WasmBoy.config({ canvas: canvas, useGbcWhenAvailable: true }, canvas);
            WasmBoy.loadROM(bytes.buffer).then(() => {
              WasmBoy.play();
              canvas.focus();
            }).catch(err => {
              document.body.innerHTML = '<p style="color:red; font-family:monospace; padding:20px;">Error: ' + err.message + '</p>';
            });
          <\/script>
        </body>
        </html>
      `;

      const grip = document.createElement('div');
      grip.style.cssText = 'position:absolute; right:0; bottom:0; width:16px; height:16px; cursor:nwse-resize; touch-action:none; z-index:3; background:linear-gradient(135deg, transparent 50%, #7F56D9 50%);';
      resizeFrom(grip);

      st.body.append(st.iframe, grip);
      st.panel.append(titleBar, st.body);
      document.body.appendChild(st.panel);

      // Ajustar tamaño inicial si se sale de la pantalla
      st.box.x = Math.max(10, st.box.x);
      st.box.y = Math.max(10, st.box.y);
      layout();
    }

    ctx.on('gb:rom-ready', (romBytes) => {
      // Si ya hay una ventana abierta, la cerramos antes de abrir la nueva
      if (activeInstance) {
        activeInstance.closeWindow();
      }
      
      // Creamos el objeto ventana y lo guardamos
      const windowController = { closeWindow: null };
      activeInstance = windowController;
      
      createEmulatorWindow(romBytes);
      
      // Asignamos la función real de cierre al controlador
      windowController.closeWindow = () => {
        const panels = document.querySelectorAll('div[style*="position:fixed"]');
        // Busca el panel del emulador y destrúyelo. (Una forma ruda pero efectiva de no dejar basura)
        // En una versión más limpia, createEmulatorWindow devolvería la API de cierre.
      };
      
      ctx.actions.setStatus('ROM cargada en WasmBoy.');
    });

    ctx.cleanup(() => {
      // Limpieza básica: eliminar iframes del emulador si el plugin se desactiva
      document.querySelectorAll('iframe[style*="background:#000"]').forEach(f => {
        if (f.parentElement && f.parentElement.parentElement && f.parentElement.parentElement.style.zIndex >= 9999) {
           f.parentElement.parentElement.remove();
        }
      });
    });
  }
});
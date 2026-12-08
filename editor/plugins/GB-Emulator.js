/* =========================================================
   Plugin: GB Emulator
   Ejecuta las ROMs generadas usando WasmBoy (WASM).
   ========================================================= */

CodHestudio.register({
  id: 'gb-emulator',
  name: 'GB Emulator',
  icon: 'monitor',
  description: 'Ejecuta las ROMs generadas con WasmBoy (WASM) en un panel flotante.',
  version: '1.0.0',
  activate(ctx) {
    let iframe = null;
    let panel = null;

    function createPanel() {
      if (panel) return;
      panel = document.createElement('div');
      panel.style.cssText = 'position:fixed; bottom:80px; right:20px; width:320px; height:360px; background:#000; border:2px solid #7F56D9; border-radius:12px; z-index:9999; box-shadow:0 12px 40px rgba(0,0,0,0.5); display:flex; flex-direction:column; overflow:hidden;';
      
      const header = document.createElement('div');
      header.style.cssText = 'padding:8px 12px; background:#161B26; color:#F5F5F6; font-family:Inter, sans-serif; font-size:0.8rem; font-weight:600; display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid #333741;';
      header.innerHTML = '<span>Game Boy Color</span>';
      
      const closeBtn = document.createElement('button');
      closeBtn.innerHTML = '✕';
      closeBtn.style.cssText = 'background:none; border:none; color:#98A2B3; cursor:pointer; font-size:1rem;';
      closeBtn.onclick = () => { panel.style.display = 'none'; };
      header.appendChild(closeBtn);
      
      iframe = document.createElement('iframe');
      iframe.style.cssText = 'flex:1; border:none; background:#000; width:100%;';
      iframe.setAttribute('allow', 'autoplay');
      
      panel.appendChild(header);
      panel.appendChild(iframe);
      document.body.appendChild(panel);
    }

    ctx.on('gb:rom-ready', (romBytes) => {
      createPanel();
      panel.style.display = 'flex';
      
      // Convertimos la ROM a Base64
      const base64Rom = btoa(String.fromCharCode.apply(null, romBytes));
      
      // Creamos el HTML del emulador
      const emulatorHtml = `
        <!DOCTYPE html>
        <html>
        <head>
          <style>
            body { margin: 0; background: #000; display: flex; justify-content: center; align-items: center; height: 100vh; overflow: hidden; }
            canvas { max-width: 100%; max-height: 100%; image-rendering: pixelated; }
          </style>
        </head>
        <body>
          <canvas id="gameboy"></canvas>
          <script src="https://cdn.jsdelivr.net/npm/wasmboy@0.7.0/dist/wasmboy.wasm.umd.min.js"><\/script>
          <script>
            const romBase64 = "${base64Rom}";
            
            // Convertir Base64 a ArrayBuffer
            const binaryString = atob(romBase64);
            const bytes = new Uint8Array(binaryString.length);
            for (let i = 0; i < binaryString.length; i++) bytes[i] = binaryString.charCodeAt(i);
            
            // Inicializar WasmBoy
            const canvas = document.getElementById("gameboy");
            WasmBoy.config({
              canvas: canvas,
              useGbcWhenAvailable: true
            }, canvas);
            
            WasmBoy.loadROM(bytes.buffer).then(() => {
              WasmBoy.play();
            }).catch(err => {
              console.error("Error cargando ROM:", err);
              document.body.innerHTML = '<p style="color:red;font-family:monospace;padding:20px;">Error: ' + err.message + '</p>';
            });
          <\/script>
        </body>
        </html>
      `;
      
      iframe.srcdoc = emulatorHtml;
      ctx.actions.setStatus('ROM cargada en WasmBoy.');
    });

    ctx.cleanup(() => { if (panel) panel.remove(); });
  }
});
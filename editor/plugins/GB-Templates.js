/* =========================================================
   Plugin: GB Templates
   Crea la estructura y el código base para GBC.
   ========================================================= */

CodHestudio.register({
  id: 'gb-templates',
  name: 'GB Templates',
  icon: 'file-plus',
  description: 'Crea la estructura y el código base para un proyecto de Game Boy Color en C.',
  version: '1.0.0',
  activate(ctx) {
    ctx.ui.addToolbarItem({
      id: 'gb-template-btn',
      title: 'Crear proyecto GBC base',
      icon: 'gamepad-2',
      onClick: async () => {
        if (!ctx.actions.getActiveProject()) {
          return ctx.actions.setStatus('Abre un proyecto primero', true);
        }
        
        const code = `#include <gb/gb.h>
#include <stdio.h>

void main(void) {
    // Inicializar la pantalla y activar la consola
    DISPLAY_ON;
    
    // Bucle principal del juego
    while(1) {
        wait_vbl_done();
        
        // Tu lógica aquí
    }
}`;
        try {
          await ctx.actions.createFile('', 'main.c', code);
          ctx.actions.setStatus('main.c creado. ¡Listo para programar!');
        } catch (e) {
          console.error(e);
          ctx.actions.setStatus('Error al crear main.c', true);
        }
      }
    });
  }
});
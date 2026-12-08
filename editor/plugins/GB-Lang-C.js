/* =========================================================
   Plugin: GB Lang C
   Añade snippets y soporte para GBDK en Monaco.
   ========================================================= */

CodHestudio.register({
  id: 'gb-lang-c',
  name: 'GB C Language',
  icon: 'code-2',
  description: 'Soporte de lenguaje C con snippets específicos para GBDK (Game Boy).',
  version: '1.0.0',
  activate(ctx) {
    const monaco = ctx.actions.getMonaco();
    if (!monaco) return;

    // Registrar snippets para GBDK
    monaco.languages.registerCompletionItemProvider('c', {
      provideCompletionItems: () => {
        const suggestions = [
          {
            label: 'gb-header',
            kind: monaco.languages.CompletionItemKind.Snippet,
            insertText: '#include <gb/gb.h>\n#include <stdio.h>\n\nvoid main(void) {\n\tDISPLAY_ON;\n\twhile(1) {\n\t\twait_vbl_done();\n\t\t$0\n\t}\n}',
            insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            documentation: 'Estructura básica de un programa en GBDK'
          },
          {
            label: 'gb-wait',
            kind: monaco.languages.CompletionItemKind.Function,
            insertText: 'wait_vbl_done();',
            documentation: 'Espera al siguiente frame (V-Blank)'
          },
          {
            label: 'gb-sprite',
            kind: monaco.languages.CompletionItemKind.Snippet,
            insertText: 'set_sprite_tile(${1:0}, ${2:0});\nmove_sprite(${1:0}, ${3:8}, ${4:16});',
            insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            documentation: 'Establece y mueve un sprite'
          }
        ];
        return { suggestions };
      }
    });

    // Añadir un indicador visual
    ctx.ui.addStatusItem({
      id: 'gb-lang-status',
      text: 'GBDK C Ready',
      icon: 'check-circle'
    });
  }
});
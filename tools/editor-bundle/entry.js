// The editor bundle (P2-F1 part b): yjs, y-indexeddb and a small CodeMirror 6 mount, exposed as window.CollabEditor.
// The page glue (public/doc.html) uses only this surface, so the vm tests can replace it with a test double.
import * as Y from 'yjs';
import { EditorView, keymap, drawSelection } from '@codemirror/view';
import { EditorState, Compartment } from '@codemirror/state';
import { defaultKeymap } from '@codemirror/commands';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import { IndexeddbPersistence } from 'y-indexeddb';

// Colours come only from the tokens of public/app.css (design-standards.md rule 1): no colour literal below.
const theme = EditorView.theme({
  '&': {
    color: 'var(--color-text)',
    backgroundColor: 'var(--color-surface)',
    border: '1px solid var(--color-border)',
    borderRadius: 'var(--radius-md)',
    boxShadow: 'var(--shadow-1)',
    font: 'var(--text-md)/1.7 var(--font-sans)'
  },
  '&.cm-focused': { outline: '3px solid var(--color-focus)', outlineOffset: '2px' },
  '.cm-scroller': { fontFamily: 'inherit', minHeight: '16rem', maxHeight: '65vh', overflow: 'auto' },
  '.cm-content': { padding: 'var(--space-5) var(--space-6)', caretColor: 'var(--color-text)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--color-text)' },
  '.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': { backgroundColor: 'var(--color-info-bg)' }
});

const readOnlyExtension = (on) => [
  EditorState.readOnly.of(on),
  EditorView.editable.of(!on),
  EditorView.contentAttributes.of(on ? { 'aria-readonly': 'true' } : {})
];

// mount({ parent, ytext, label, readOnly }) -> { setReadOnly(on), focus(), destroy() }
// No Tab binding: Tab moves focus out of the editor (WCAG 2.1.2, AC-F14). Undo is the Yjs UndoManager (own edits only).
function mount({ parent, ytext, label, readOnly }) {
  const mode = new Compartment();
  const undoManager = new Y.UndoManager(ytext);
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: ytext.toString(),
      extensions: [
        keymap.of([...defaultKeymap, ...yUndoManagerKeymap]),
        drawSelection(),
        EditorView.lineWrapping,
        yCollab(ytext, null, { undoManager }),
        EditorView.contentAttributes.of({ 'aria-label': label || 'Document text' }),
        mode.of(readOnlyExtension(!!readOnly)),
        theme
      ]
    })
  });
  return {
    setReadOnly: (on) => view.dispatch({ effects: mode.reconfigure(readOnlyExtension(!!on)) }),
    focus: () => view.focus(),
    destroy: () => view.destroy()
  };
}

window.CollabEditor = { Y, IndexeddbPersistence, mount };

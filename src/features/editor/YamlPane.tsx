import { useEffect, useMemo, useRef } from "react";
import { basicSetup } from "codemirror";
import { Annotation, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { yaml } from "@codemirror/lang-yaml";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";
import { validateWorkflow } from "@shared/yaml/validate";
import { parseWorkflow } from "@shared/yaml/workflow";
import { CI, fileKey, splitNode } from "./model";
import { useEditor, type EditorStore, branchOf, writableBranches } from "./store";

export const DEBOUNCE_MS = 300;

/** Marks a doc replacement that came from the store (graph/properties edit), so it is not written back. */
const fromStore = Annotation.define<boolean>();

// Colors and font come from the app's CSS variables, so light/dark follow the theme toggle.
const theme = EditorView.theme({
  "&": { height: "100%", color: "var(--fg)", backgroundColor: "var(--bg)", fontSize: "12px" },
  ".cm-scroller": { fontFamily: "var(--font-mono)" },
  ".cm-gutters": { backgroundColor: "var(--bg-inset)", color: "var(--fg-subtle)", borderRight: "1px solid var(--border-soft)" },
  ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "color-mix(in srgb, var(--muted) 60%, transparent)" },
  "&.cm-focused .cm-cursor": { borderLeftColor: "var(--fg)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": { backgroundColor: "color-mix(in srgb, var(--accent) 25%, transparent)" },
  ".cm-matchingBracket": { backgroundColor: "color-mix(in srgb, var(--accent) 20%, transparent)" },
});
const highlight = syntaxHighlighting(
  HighlightStyle.define([
    { tag: t.propertyName, color: "var(--accent)" },
    { tag: t.string, color: "var(--ok)" },
    { tag: [t.number, t.bool, t.null], color: "var(--warn)" },
    { tag: t.comment, color: "var(--fg-subtle)", fontStyle: "italic" },
    { tag: [t.labelName, t.typeName], color: "var(--bad)" },
    { tag: [t.meta, t.punctuation, t.separator], color: "var(--fg-muted)" },
  ]),
);

const NO_LINES = new Map<string, number>();
const jobLines = (text: string) => {
  const p = parseWorkflow(text);
  return p.ok ? new Map(p.jobs.map((j) => [j.id, j.line])) : NO_LINES;
};

/** Line of an issue: the job key line for job issues, "at line N" of a YAML parse error, else none. */
const lineOf = (lines: Map<string, number>, i: { job?: string; message: string }) => (i.job ? lines.get(i.job) : Number(/at line (\d+)/.exec(i.message)?.[1]) || undefined);

/**
 * YAML tab: CodeMirror 6 on the selected file. Editable for `ci` files with push permission; typing reaches
 * `store.setText` after a short pause, and the issues of the stored text are listed below.
 */
export function YamlPane({ store, canWrite }: { store: EditorStore; canWrite: boolean }) {
  const tree = useEditor(store, (s) => s.tree);
  // no selection: the first file of the list on the left (ci files sorted by path)
  const firstFk = useMemo(() => {
    const keys = tree?.files.map(fileKey) ?? [];
    return keys.filter((k) => k.startsWith(`${CI}:`)).sort()[0] ?? keys[0];
  }, [tree]);
  const fk = useEditor(store, (s) => s.selection.fileKey) ?? firstFk;
  const text = useEditor(store, (s) => (fk === undefined ? undefined : s.texts[fk]));
  const deleted = useEditor(store, (s) => (fk ? s.deleted.has(fk) : false));
  const editable = canWrite && !!fk && writableBranches(tree).has(branchOf(fk)) && !deleted;
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const issues = useMemo(() => (fk && text !== undefined ? validateWorkflow(fk.slice(fk.indexOf(":") + 1), text) : []), [fk, text]);
  // a second parse only when some issue belongs to a job: a clean file is parsed once per edit
  const lines = useMemo(() => (text !== undefined && issues.some((i) => i.job) ? jobLines(text) : NO_LINES), [text, issues]);

  // One view per file: created with the stored text, scrolled to the selected job's key line.
  useEffect(() => {
    if (fk === undefined || !host.current) return;
    const doc = store.getState().texts[fk] ?? "";
    const flush = () => {
      clearTimeout(pending.current);
      pending.current = undefined;
      const v = view.current;
      if (v && v.state.sliceDoc() !== store.getState().texts[fk]) store.setText(fk, v.state.sliceDoc());
    };
    const state = EditorState.create({
      doc,
      extensions: [
        // keep CRLF files CRLF: CodeMirror joins lines with "\n" by default
        EditorState.lineSeparator.of(doc.includes("\r\n") ? "\r\n" : "\n"),
        basicSetup,
        yaml(),
        theme,
        highlight,
        EditorState.readOnly.of(!editable),
        EditorView.contentAttributes.of({ "aria-label": `${fk}${editable ? "" : " (read-only)"}` }),
        // outside controls (toolbar, properties) edit the store text: make it current before they run
        EditorView.domEventHandlers({ blur: () => flush() }),
        EditorView.updateListener.of((u) => {
          if (!u.docChanged || u.transactions.some((tr) => tr.annotation(fromStore))) return;
          clearTimeout(pending.current);
          pending.current = setTimeout(flush, DEBOUNCE_MS);
        }),
      ],
    });
    const v = new EditorView({ state, parent: host.current });
    view.current = v;
    // selected job (read once: later graph selections must not rebuild the view) → its key line at the top
    const { nodeId } = store.getState().selection;
    const job = nodeId ? splitNode(nodeId) : undefined;
    const line = job?.fk === fk ? jobLines(doc).get(job.job) : undefined;
    if (line) {
      const pos = v.state.doc.line(line).from;
      v.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "start", yMargin: 24 }) });
    }
    return () => {
      flush(); // switching file or tab must not drop the last keystrokes
      v.destroy();
      view.current = null;
    };
  }, [store, fk, editable]);

  // Edits made elsewhere (graph, properties panel) replace the doc unless local typing is still pending.
  useEffect(() => {
    const v = view.current;
    if (!v || text === undefined || pending.current !== undefined || v.state.sliceDoc() === text) return;
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text }, annotations: fromStore.of(true) });
  }, [text]);

  function goto(line: number) {
    const v = view.current;
    if (!v) return;
    const pos = v.state.doc.line(Math.min(line, v.state.doc.lines)).from;
    v.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
    v.focus();
  }

  if (fk === undefined) return <div className="p-4 text-[12px] text-fg-muted">No workflow files</div>;
  return (
    <div className="h-full flex flex-col min-h-0">
      <div className="flex items-center gap-2 px-3 py-1.5 border-b border-border-soft text-[12px]">
        <span className="mono truncate">{fk}</span>
        {!editable && <span className="text-fg-muted">· read-only</span>}
      </div>
      <div ref={host} className="flex-1 min-h-0 overflow-hidden" />
      <section aria-label="Issues" className="max-h-40 overflow-y-auto border-t border-border-soft bg-bg-inset text-[12px]">
        {issues.length ? (
          <ul>
            {issues.map((i, n) => {
              const line = lineOf(lines, i);
              return (
                <li key={n}>
                  <button type="button" disabled={!line} onClick={() => line && goto(line)} className="w-full text-left px-3 py-1 flex gap-2 text-bad enabled:hover:bg-panel enabled:cursor-pointer">
                    <span className="mono w-14 shrink-0 text-fg-muted">{line ? `line ${line}` : ""}</span>
                    <span className="mono whitespace-pre-line">{i.message}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="px-3 py-1 text-fg-muted">No issues</div>
        )}
      </section>
    </div>
  );
}

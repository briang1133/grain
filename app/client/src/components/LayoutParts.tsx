// Pieces shared by the TRD's model and metric view layout cards.
import { useId, useMemo, useState } from "react";

export interface LayoutTargets {
  /** Where the model lands in prod, without its name: `catalog.schema`. */
  prod: string | null;
  /** The issue's dev schema: `catalog.schema`. */
  dev: string | null;
}

/** Split a comma-separated field into its trimmed, non-empty items. */
export const list = (text: string) =>
  text
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

export const field = (label: string, el: React.ReactNode) => (
  <label className="layout-field">
    <span className="small muted">{label}</span>
    {el}
  </label>
);

interface Entry {
  yaml: string;
  layout: unknown;
  problems: string[];
}

/** A layout as YAML, checked as it is typed. Shared by model and metric view layouts. */
export function YamlEditor<E extends Entry>({
  entry,
  check,
  label,
  onSave,
  onCancel,
}: {
  entry: E;
  check: (yaml: string) => E;
  label: string;
  onSave: (e: E) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(entry.yaml);
  const checked = useMemo(() => check(text), [text, check]);
  const id = useId();
  return (
    <div className="layout-yaml">
      <label className="sr-only" htmlFor={id}>
        {label}
      </label>
      <textarea
        id={id}
        className="field mono"
        rows={Math.min(40, Math.max(10, text.split("\n").length + 1))}
        value={text}
        onChange={(e) => setText(e.target.value)}
        spellCheck={false}
      />
      {checked.problems.length > 0 ? (
        <ul className="small problem">
          {checked.problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : (
        <p className="small ok-text">The layout is valid.</p>
      )}
      <div className="row actions">
        <button type="button" className="button primary" onClick={() => onSave(checked)}>
          {checked.layout ? "Save layout" : "Save with problems"}
        </button>
        <button type="button" className="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

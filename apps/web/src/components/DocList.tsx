import { useState } from "react";
import { deleteJson, postJson } from "../lib/api";
import type { DeleteDocumentResponse, DocumentSummary, ReadSummary } from "../lib/types";
import { percent, dateWords, plural } from "../lib/util";
import { Icon } from "./Icons";
import { messageOf, Proof } from "./Proof";
import type { ToastTone } from "./Toasts";

/**
 * Every file the brain has read, one row each, with the numbers it claims:
 * what kind of document it is, when it was issued, how much of it it could read.
 */
export function DocList(props: {
  documents: DocumentSummary[];
  /** A model key is set, so reading a file again can find more. */
  canReread: boolean;
  onChanged: () => void;
  onToast: (text: string, tone?: ToastTone) => void;
}): JSX.Element {
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const remove = async (file: string): Promise<void> => {
    if (!window.confirm(`Remove ${file}? What was read from it is forgotten too. Your typed answers stay.`)) return;
    setBusy(file);
    try {
      await deleteJson<DeleteDocumentResponse>(`/api/documents/${encodeURIComponent(file)}`);
      if (open === file) setOpen(null);
      props.onToast("Document removed.");
      props.onChanged();
    } catch (e) {
      props.onToast(messageOf(e), "error");
    } finally {
      setBusy(null);
    }
  };

  const reread = async (file: string): Promise<void> => {
    setBusy(file);
    try {
      const r = await postJson<ReadSummary>(`/api/documents/${encodeURIComponent(file)}/reread`, {});
      if (r.modelError) props.onToast(`Your model did not answer: ${r.modelError}`, "error");
      else
        props.onToast(
          `Read again: ${plural(r.facts, "detail", "details")} found${r.unconfirmed ? `, ${r.unconfirmed} to check on Profile` : ""}.`,
        );
      props.onChanged();
    } catch (e) {
      props.onToast(messageOf(e), "error");
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="card docs" aria-label="Documents">
      <h3 className="section-title">Documents</h3>
      <ul className="doc-list">
        {props.documents.map((d) => (
          <li key={d.file} className={`doc-row${d.readable ? "" : " doc-unreadable"}`}>
            <div className="doc-main">
              <button
                type="button"
                className="doc-toggle"
                onClick={() => setOpen(open === d.file ? null : d.file)}
                aria-expanded={open === d.file}
                aria-label={`${open === d.file ? "Hide" : "Show"} ${d.file}`}
              >
                <span className={`chev${open === d.file ? " chev-open" : ""}`}>
                  <Icon name="chevron" />
                </span>
              </button>
              <span className="doc-file mono">{d.file}</span>
              <span className="doc-title">{d.title && d.title !== d.file ? d.title : ""}</span>
              <span className="doc-kind">{d.kind.replace("_", " ")}</span>
              <span className="doc-issued">{d.issued ? dateWords(d.issued) : ""}</span>
              <span className="doc-num doc-num-extra mono">{d.pages} p</span>
              <span className="doc-num mono">{plural(d.facts, "detail", "details")}</span>
              <span className="doc-num doc-num-extra mono" title="How sure the reader is of its own read">
                {percent(d.confidence)}
              </span>
              <span className="doc-end">
                {!d.readable && <span className="pill">not readable</span>}
                {props.canReread && (
                  <button
                    type="button"
                    className="btn btn-quiet btn-small"
                    disabled={busy !== null}
                    onClick={() => void reread(d.file)}
                  >
                    {busy === d.file ? "Reading…" : "Read again"}
                  </button>
                )}
                <button
                  type="button"
                  className="icon-btn"
                  disabled={busy !== null}
                  onClick={() => void remove(d.file)}
                  aria-label={`Remove ${d.file}`}
                  title="Remove"
                >
                  <Icon name="x" />
                </button>
              </span>
            </div>

            {open === d.file && (
              <div className="doc-peek">
                <DocPeek doc={d} />
              </div>
            )}
          </li>
        ))}
      </ul>
      {props.documents.length === 0 && (
        <p className="empty-line">No documents yet. Add your resume, marksheets or ID to start.</p>
      )}
    </section>
  );
}

/** The first page or the text itself — whatever the format can show. */
function DocPeek(props: { doc: DocumentSummary }): JSX.Element {
  if (props.doc.file.toLowerCase().endsWith(".pdf")) {
    return <Proof source={{ kind: "document", file: props.doc.file, page: 0, bbox: { x: 0, y: 0, w: 0, h: 0 }, confidence: 1 }} />;
  }
  return <Proof source={{ kind: "document", file: props.doc.file, page: 0, line: 0, bbox: { x: 0, y: 0, w: 0, h: 0 }, confidence: 1 }} />;
}

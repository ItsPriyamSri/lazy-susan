import { useCallback, useEffect, useState } from "react";
import { deleteJson, getJson, postJson } from "../lib/api";
import { keyLabel, type ProfileResponse, type SavedAnswer, type Unconfirmed } from "../lib/agent";
import { plural } from "../lib/util";
import { Icon } from "./Icons";
import { messageOf } from "./Proof";

/**
 * What the agent knows about you, and where each value came from. Values a
 * model proposed but the program could not find in the file wait here for a
 * yes; values two documents disagree on wait here for a pick. Neither is
 * typed into a form until you decide.
 */
export function ProfilePage(props: { onToast: (text: string) => void; onChanged: () => void }): JSX.Element {
  const [data, setData] = useState<ProfileResponse | null>(null);
  const [answers, setAnswers] = useState<SavedAnswer[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [p, a] = await Promise.all([
        getJson<ProfileResponse>("/api/profile"),
        getJson<{ answers: SavedAnswer[] }>("/api/answers"),
      ]);
      setData(p);
      setAnswers(a.answers);
      setError(null);
    } catch (e) {
      setError(messageOf(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const confirm = async (key: string, value: string, file?: string): Promise<void> => {
    try {
      await postJson("/api/profile/confirm", { key, value, file });
      props.onToast(`${keyLabel(key)} is set to "${value}".`);
      props.onChanged();
      await load();
    } catch (e) {
      setError(messageOf(e));
    }
  };

  const dismiss = async (u: Unconfirmed): Promise<void> => {
    try {
      await postJson("/api/profile/dismiss", { key: u.key, value: u.value, file: u.file });
      await load();
    } catch (e) {
      setError(messageOf(e));
    }
  };

  if (!data) return error ? <p className="field-error">{error}</p> : <div className="tall-skel skel" />;

  const toCheck = data.unconfirmed.length + data.conflicts.length;

  return (
    <div className="stack">
      <header className="page-head">
        <h1>Profile</h1>
        <p className="muted">
          {plural(data.items.length, "value", "values")} the agent can use.{" "}
          {toCheck > 0 ? `${plural(toCheck, "thing needs", "things need")} your yes first.` : "Nothing waiting on you."}
          {data.model ? ` Reading with ${data.model.model}.` : " No model key set, so documents are read by their labels only."}
        </p>
      </header>

      {error && <p className="field-error">{error}</p>}

      {data.conflicts.length > 0 && (
        <section className="card">
          <h3 className="section-title">
            <Icon name="warning" /> Your documents disagree
          </h3>
          <ul className="profile-list">
            {data.conflicts.map((c) => (
              <li key={c.key} className="profile-row profile-row-ask">
                <div className="profile-key">{keyLabel(c.key)}</div>
                <div className="profile-choices">
                  {c.values.map((v) => (
                    <button key={v.value} type="button" className="btn btn-chip" onClick={() => void confirm(c.key, v.value)}>
                      {v.value} <span className="muted">· {v.from}</span>
                    </button>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {data.unconfirmed.length > 0 && (
        <section className="card">
          <h3 className="section-title">
            <Icon name="eye" /> Check these
          </h3>
          <p className="settings-hint">
            Your model read these, but the exact words were not found in the file (or it was a photo). Say yes only if
            they are right.
          </p>
          <ul className="profile-list">
            {data.unconfirmed.map((u, i) => (
              <CheckRow key={`${u.file}-${u.key}-${i}`} item={u} onConfirm={confirm} onDismiss={dismiss} />
            ))}
          </ul>
        </section>
      )}

      <section className="card">
        <h3 className="section-title">
          <Icon name="check" /> What it fills from
        </h3>
        {data.items.length === 0 ? (
          <p className="muted">Nothing yet. Add a resume or marksheet on the Overview page.</p>
        ) : (
          <ul className="profile-list">
            {data.items.map((it) => (
              <li key={it.key} className="profile-row">
                <div className="profile-key">{keyLabel(it.key)}</div>
                <div className="profile-value">{it.value}</div>
                <div className="profile-from mono">{it.from === "you" ? "you said" : it.from}</div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <AnswerBank answers={answers} onChange={load} onError={setError} />
    </div>
  );
}

function CheckRow(props: {
  item: Unconfirmed;
  onConfirm: (key: string, value: string, file?: string) => Promise<void>;
  onDismiss: (u: Unconfirmed) => Promise<void>;
}): JSX.Element {
  const u = props.item;
  const [value, setValue] = useState(u.value);
  return (
    <li className="profile-row profile-row-ask">
      <div className="profile-key">
        {u.label && u.label !== u.key ? u.label : keyLabel(u.key)}
        <span className="profile-from mono"> · {u.file}</span>
      </div>
      <p className="field-reason">{u.reason}</p>
      {u.quote && <p className="profile-quote mono">"{u.quote}"</p>}
      <div className="profile-choices">
        <input className="input profile-input" value={value} onChange={(e) => setValue(e.target.value)} aria-label={`Value for ${u.key}`} />
        <button type="button" className="btn btn-primary" disabled={!value.trim()} onClick={() => void props.onConfirm(u.key, value.trim(), u.file)}>
          Yes, use this
        </button>
        <button type="button" className="btn btn-quiet" onClick={() => void props.onDismiss(u)}>
          Wrong
        </button>
      </div>
    </li>
  );
}

function AnswerBank(props: { answers: SavedAnswer[]; onChange: () => Promise<void>; onError: (e: string) => void }): JSX.Element {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");

  const add = async (): Promise<void> => {
    try {
      await postJson("/api/answers", { question, answer });
      setQuestion("");
      setAnswer("");
      await props.onChange();
    } catch (e) {
      props.onError(messageOf(e));
    }
  };

  const remove = async (q: string): Promise<void> => {
    try {
      await deleteJson(`/api/answers?question=${encodeURIComponent(q)}`);
      await props.onChange();
    } catch (e) {
      props.onError(messageOf(e));
    }
  };

  return (
    <section className="card">
      <h3 className="section-title">
        <Icon name="pen" /> Saved answers
      </h3>
      <p className="settings-hint">
        Every answer you give a form is kept here and reused when the same question comes up again, on any site.
      </p>
      {props.answers.length > 0 && (
        <ul className="profile-list">
          {props.answers.map((a) => (
            <li key={a.question} className="profile-row">
              <div className="profile-key">{a.question}</div>
              <div className="profile-value">{a.answer.length > 160 ? `${a.answer.slice(0, 160)}…` : a.answer}</div>
              <button type="button" className="icon-btn" aria-label={`Forget the answer to ${a.question}`} onClick={() => void remove(a.question)}>
                <Icon name="x" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="answer-add">
        <input className="input" placeholder="Question, as forms ask it (e.g. Father's name)" value={question} onChange={(e) => setQuestion(e.target.value)} />
        <textarea className="input" rows={2} placeholder="Your answer" value={answer} onChange={(e) => setAnswer(e.target.value)} />
        <button type="button" className="btn" disabled={!question.trim() || !answer.trim()} onClick={() => void add()}>
          Add
        </button>
      </div>
    </section>
  );
}

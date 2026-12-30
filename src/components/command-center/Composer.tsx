"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { CommandChannel } from "@/lib/command-center/channels";
import type { OutgoingMessage } from "@/lib/command-center/outbox";
import { MAX_MESSAGE, MAX_NAME, cleanName } from "@/lib/command-center/outgoing";
import s from "./CommandCenter.module.css";

const NAME_KEY = "command-center:name";
const readName = () => {
  try {
    return cleanName(localStorage.getItem(NAME_KEY));
  } catch {
    return null;
  }
};

type Props = { channel: CommandChannel; outgoing: OutgoingMessage[]; onQueued: () => void };

export function Composer({ channel, outgoing, onQueued }: Props) {
  const [name, setName] = useState<string | null>(null);
  const [naming, setNaming] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Kept until the server accepts it, so pressing Send again after a dropped reply can't post twice.
  const pendingId = useRef<string | null>(null);

  useEffect(() => {
    const n = readName();
    setName(n);
    setNaming(!n);
  }, []);

  const send = async (body: string, retry?: string) => {
    if (busy || !name) return false;
    setBusy(true);
    setProblem(null);
    // A retry is a new message: reusing the draft's id would make the server drop it as a repeat.
    const id = retry ? crypto.randomUUID() : (pendingId.current ??= crypto.randomUUID());
    try {
      const r = await fetch("/api/command-center/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, channel: channel.id, name, text: body, retry }),
      });
      if (!r.ok) {
        const j = (await r.json().catch(() => ({}))) as { error?: string };
        setProblem(j.error ?? "The message wasn't sent. Try again.");
        return false;
      }
      if (!retry) pendingId.current = null;
      onQueued();
      return true;
    } catch {
      setProblem("No connection. Your message is still here, so try again.");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const saveName = (e: FormEvent) => {
    e.preventDefault();
    const n = cleanName(draftName);
    if (!n) return setProblem("Discord won't accept that name. Try another one.");
    try {
      localStorage.setItem(NAME_KEY, n);
    } catch {
      /* Private browsing: the name lasts until the page closes. */
    }
    setName(n);
    setNaming(false);
    setProblem(null);
  };

  if (naming)
    return (
      <form className={s.composer} onSubmit={saveName}>
        {problem && <p className={s.problem} role="alert">{problem}</p>}
        <label className={s.nameLabel} htmlFor="cc-name">
          What name should Discord show on your messages?
        </label>
        <div className={s.row}>
          <input id="cc-name" value={draftName} maxLength={MAX_NAME} autoComplete="off" onChange={(e) => setDraftName(e.target.value)} />
          <button type="submit" className={s.send} disabled={!draftName.trim()}>
            Save
          </button>
        </div>
      </form>
    );

  const submit = async () => {
    const body = text.trim();
    if (body && (await send(body))) setText("");
  };

  return (
    <form
      className={s.composer}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {outgoing.length > 0 && (
        <ul className={s.outgoing} aria-live="polite">
          {outgoing.map((m) => (
            <li key={m.id}>
              <span>{m.text}</span>
              {m.failed ? (
                <button type="button" className={s.link} onClick={() => void send(m.text, m.id)}>
                  Not sent. Try again
                </button>
              ) : (
                <span>Sending</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {problem && <p className={s.problem} role="alert">{problem}</p>}
      <div className={s.row}>
        <label className={s.sr} htmlFor="cc-message">
          Message {channel.name}
        </label>
        <textarea
          id="cc-message"
          rows={1}
          value={text}
          maxLength={MAX_MESSAGE}
          placeholder={`Message ${channel.name}`}
          onChange={(e) => {
            setText(e.target.value);
            pendingId.current = null;
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submit();
            }
          }}
        />
        <button type="submit" className={s.send} disabled={busy || !text.trim()}>
          Send
        </button>
      </div>
      <div className={s.as}>
        <span>Posts to Discord as {name}</span>
        <button
          type="button"
          className={s.link}
          onClick={() => {
            setDraftName(name ?? "");
            setNaming(true);
          }}
        >
          Change
        </button>
      </div>
    </form>
  );
}

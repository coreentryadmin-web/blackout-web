"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { CommandChannel } from "@/lib/command-center/channels";
import { quoteFor, type CommandMessage } from "@/lib/command-center/messages";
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

type Outgoing = { id: string; text: string; failed: boolean; discordId?: string };
type Status = Record<string, { status: string; discordId: string | null }>;
type Props = {
  channel: CommandChannel;
  /** Put in front of the message, so people reading in Discord know which trade is meant. */
  about?: string;
  messages: CommandMessage[] | undefined;
  /** The message being answered. */
  quote?: { author: string; text: string } | null;
  onQuoteDone?: () => void; onSent: () => void; onSubmit: () => void;
};

export function Composer({ channel, about, quote, onQuoteDone, messages, onSent, onSubmit }: Props) {
  const field = useId();
  const [sending, setSending] = useState<Outgoing[]>([]);
  const [name, setName] = useState<string | null>(null);
  const [naming, setNaming] = useState(false);
  const nameBox = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (quote) box.current?.focus();
  }, [quote]);
  const [draftName, setDraftName] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Kept until the server accepts it, so pressing Send again after a dropped reply can't post twice.
  const pendingId = useRef<string | null>(null);

  useEffect(() => {
    const read = () => setName(readName());
    read();
    // Every open chat uses the same name.
    window.addEventListener(NAME_KEY, read);
    return () => window.removeEventListener(NAME_KEY, read);
  }, []);
  useEffect(() => {
    if (naming) nameBox.current?.focus();
  }, [naming]);

  // Ask how the sent messages are doing until each one has reached Discord or failed.
  const waiting = sending.filter((m) => !m.failed && !m.discordId).map((m) => m.id).join();
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(async () => {
      try {
        const r = await fetch(`/api/command-center/messages?ids=${waiting}`);
        if (!r.ok) return;
        const j = (await r.json()) as Status;
        setSending((l) => l.map((m) => (j[m.id] ? { ...m, failed: j[m.id].status === "failed", discordId: j[m.id].discordId ?? undefined } : m)));
        if (Object.values(j).some((x) => x.status === "sent")) onSent();
      } catch {
        /* the next round asks again */
      }
    }, 1_500);
    return () => clearInterval(t);
  }, [waiting, onSent]);
  // Once the message is in the chat above, it no longer needs a line down here.
  const outgoing = sending.filter((m) => !m.discordId || !messages?.some((x) => x.id === m.discordId));

  const send = async (body: string, retry?: string, as = name) => {
    if (busy || !as) return false;
    setBusy(true);
    setProblem(null);
    // A retry is a new message: reusing the draft's id would make the server drop it as a repeat.
    const id = retry ? crypto.randomUUID() : (pendingId.current ??= crypto.randomUUID());
    try {
      const r = await fetch("/api/command-center/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, channel: channel.id, name: as, text: body }),
      });
      if (!r.ok) {
        const j = (await r.json().catch(() => ({}))) as { error?: string };
        setProblem(j.error ?? "The message wasn't sent. Try again.");
        return false;
      }
      if (!retry) pendingId.current = null;
      setSending((l) => [...l.filter((m) => m.id !== retry), { id, text: body, failed: false }].slice(-10));
      onSubmit();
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
    window.dispatchEvent(new Event(NAME_KEY));
    setName(n);
    setNaming(false);
    setProblem(null);
    if (!name && text.trim()) void submit(n);
  };

  const submit = async (as = name) => {
    if (!text.trim()) return;
    const body = (quote ? quoteFor(quote.author, quote.text) : "") + (about ? `$${about}: ${text.trim()}` : text.trim());
    if (!as) return setNaming(true);
    if (await send(body, undefined, as)) {
      setText("");
      onQuoteDone?.();
    }
  };

  if (naming)
    return (
      <form className={s.composer} onSubmit={saveName}>
        {problem && <p className={s.problem} role="alert">{problem}</p>}
        <label className={s.nameLabel} htmlFor={`cc-name-${field}`}>
          What name should Discord show on your messages?
        </label>
        <div className={s.row}>
          <input ref={nameBox} id={`cc-name-${field}`} value={draftName} maxLength={MAX_NAME} autoComplete="off" onChange={(e) => setDraftName(e.target.value)} />
          <button type="submit" className={s.send} disabled={!draftName.trim()}>
            {!name && text.trim() ? "Save and send" : "Save"}
          </button>
        </div>
      </form>
    );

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
              <span>{m.text.replace(/^> .*\n/, "")}</span>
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
      {quote && (
        <div className={s.quoting}>
          <span>
            Replying to <strong>{quote.author}</strong>: {quote.text || "a picture"}
          </span>
          <button type="button" className={s.link} onClick={onQuoteDone}>
            Cancel
          </button>
        </div>
      )}
      <div className={s.row}>
        <label className={s.sr} htmlFor={`cc-message-${field}`}>
          {about ? `Message about ${about}` : `Message ${channel.name}`}
        </label>
        <textarea
          ref={box}
          id={`cc-message-${field}`}
          rows={1}
          value={text}
          maxLength={MAX_MESSAGE - (about ? about.length + 3 : 0) - (quote ? 200 : 0)}
          placeholder={about ? "Write about this trade" : `Message ${channel.name}`}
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
      {name && <div className={s.as}>
        <span>{about ? `Posts to ${channel.name} as ${name}, starting with $${about}` : `Posts to Discord as ${name}`}</span>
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
      </div>}
    </form>
  );
}

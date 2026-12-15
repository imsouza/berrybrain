"use client";

import { useEffect, useRef, useState } from "react";
import { Dialog } from "./dialog";

/*
 * The questions of the interface: "are you sure?" and "which name?". They replace the
 * windows of the browser, which ignore the theme and say the address of the site.
 */

type Confirmation = { kind: "confirm"; title: string; text?: string; action: string; cancel?: string; danger?: boolean };
type TextQuestion = { kind: "text"; title: string; text?: string; label: string; value?: string; action: string };
type Question = (Confirmation | TextQuestion) & { answer: (value: string | null) => void };

let show: ((question: Question) => void) | null = null;

export function askConfirmation(question: Omit<Confirmation, "kind">): Promise<boolean> {
  return new Promise((resolve) => {
    if (!show) return resolve(window.confirm([question.title, question.text].filter(Boolean).join("\n\n")));
    show({ ...question, kind: "confirm", answer: (value) => resolve(value !== null) });
  });
}

/** The text without spaces around it, or null when the person gives up or writes nothing. */
export function askText(question: Omit<TextQuestion, "kind">): Promise<string | null> {
  return new Promise((resolve) => {
    if (!show) return resolve(window.prompt(question.title, question.value)?.trim() || null);
    show({ ...question, kind: "text", answer: (value) => resolve(value?.trim() || null) });
  });
}

export function UserQuestions() {
  const [question, setQuestion] = useState<Question | null>(null);
  useEffect(() => {
    show = (next) => setQuestion((current) => {
      current?.answer(null);
      return next;
    });
    return () => { show = null; };
  }, []);
  if (!question) return null;
  return <QuestionWindow key={question.title} question={question} onAnswer={(value) => { setQuestion(null); question.answer(value); }} />;
}

function QuestionWindow({ question, onAnswer }: { question: Question; onAnswer: (value: string | null) => void }) {
  const [text, setText] = useState(question.kind === "text" ? question.value || "" : "");
  const field = useRef<HTMLInputElement>(null);
  const action = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (question.kind === "text") { field.current?.focus(); field.current?.select(); } else action.current?.focus();
  }, [question.kind]);
  const ready = question.kind === "confirm" || Boolean(text.trim());
  return (
    <Dialog
      size="sm"
      role={question.kind === "confirm" ? "alertdialog" : "dialog"}
      title={question.title}
      description={question.text}
      onClose={() => onAnswer(null)}
      footer={(
        <>
          <button type="button" className="bb-action px-4 text-sm font-medium" onClick={() => onAnswer(null)}>
            {question.kind === "confirm" && question.cancel || "Cancel"}
          </button>
          <button
            ref={action}
            type="button"
            className="bb-action bb-action--primary px-4 text-sm font-semibold"
            disabled={!ready}
            onClick={() => onAnswer(text)}
          >
            {question.action}
          </button>
        </>
      )}
    >
      {question.kind === "text" && (
        <form onSubmit={(event) => { event.preventDefault(); if (ready) onAnswer(text); }}>
          <label className="block text-sm font-medium">
            {question.label}
            <input ref={field} className="bb-field mt-2" value={text} maxLength={200} onChange={(event) => setText(event.target.value)} />
          </label>
        </form>
      )}
    </Dialog>
  );
}

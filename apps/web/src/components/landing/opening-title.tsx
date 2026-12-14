import { Fragment, type ReactNode } from "react";

/** Each word is behind a line of its own. A line break in the text stays in the title. */
export function eachWord(text: string, draw: (word: string, index: number) => ReactNode) {
  return text.split(/(?<=\n)| /).map((word, index, words) => (
    <Fragment key={`${word}-${index}`}>
      {index > 0 && " "}
      {words[index - 1]?.endsWith("\n") && <br />}
      <span className="bb-scene-word">{draw(word.trim(), index)}</span>
    </Fragment>
  ));
}

/** The first thing to read. Only CSS moves it: it must not wait for the script. */
export function OpeningTitle({ text }: { text: string }) {
  return (
    <h1 className="bb-scene-title">
      {eachWord(text, (word, index) => <span className="bb-word-up" style={{ animationDelay: `${index * 0.08}s` }}>{word}</span>)}
    </h1>
  );
}

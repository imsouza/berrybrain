import { ISSUES_URL, SUPPORT_EMAIL } from "@/lib/support";

/**
 * How to reach someone, with the link on its object: "write to x@y" when the instance
 * has a support address, or else "open an issue on GitHub".
 */
export function SupportContact({ capital = false }: { capital?: boolean }) {
  const link = "font-medium text-foreground underline decoration-border underline-offset-4 hover:decoration-current";
  const verb = (word: string) => (capital ? word[0].toUpperCase() + word.slice(1) : word);
  return SUPPORT_EMAIL ? (
    <>{verb("write")} to <a href={`mailto:${SUPPORT_EMAIL}`} className={link}>{SUPPORT_EMAIL}</a></>
  ) : (
    <>{verb("open")} <a href={ISSUES_URL} target="_blank" rel="noreferrer" className={link}>an issue on GitHub</a></>
  );
}

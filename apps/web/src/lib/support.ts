/** Where people reach the project and this instance's operator. */
export const GITHUB_URL = "https://github.com/imsouza/berrybrain";
export const ISSUES_URL = `${GITHUB_URL}/issues`;

/** The operator's support address, when this instance was given one. */
export const SUPPORT_EMAIL = process.env.NEXT_PUBLIC_BERRYBRAIN_SUPPORT_EMAIL?.trim() || null;

/** What to do to reach someone, in words: write to the address, or else open an issue on GitHub. */
export const SUPPORT_ACTION = SUPPORT_EMAIL
  ? `write to ${SUPPORT_EMAIL}`
  : "open an issue on GitHub (github.com/imsouza/berrybrain/issues)";

/** "For privacy requests" becomes "For privacy requests, write to …." */
export const supportText = (purpose: string) => `${purpose}, ${SUPPORT_ACTION}.`;

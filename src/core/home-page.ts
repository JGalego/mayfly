import { HOME_PAGE_TIMEOUT_MS, SIGN_OUT_PATH } from "./contract.ts";

/** What an app's home page answered, as the trial run saw it. */
export interface HomePage {
  /** 0 when it gave no answer in time. */
  readonly status: number;
  readonly type: string;
  readonly body: string;
}

// A link or a form that goes to the sign-out address, however its attribute is quoted. A mention in the text is not a way out.
const SIGN_OUT_LINK = new RegExp(`\\b(?:href|action)\\s*=\\s*["']?${SIGN_OUT_PATH}`, "i");
// What the page's policy stops the browser running: a handler in an attribute, as in a tag or HTML a script writes, and a
// script without the response's nonce. A script of data, such as JSON, runs nothing, so it needs none.
const HANDLER = /<[a-z][^>]*\s(on[a-z]+)\s*=/i;
const SCRIPT_WITHOUT_NONCE = /<script\b(?![^>]*\bnonce\s*=)(?![^>]*\btype\s*=\s*["']?application\/(?:ld\+)?json)[^>]*>/i;

/** Why the home page breaks the contract, in words for the model to fix it, or null when it keeps it. */
export function homePageProblem({ status, type, body }: HomePage): string | null {
  if (status === 0) return `GET / gave no answer within ${HOME_PAGE_TIMEOUT_MS / 1000} seconds. Answer it at once, without waiting on anything that may never come.`;
  if (status !== 200 || !type.startsWith("text/html")) return `GET / answered ${status} ${type || "with no content type"}, not an HTML page.`;
  if (!SIGN_OUT_LINK.test(body)) return `The home page has no link to ${SIGN_OUT_PATH}, so people cannot sign out. Add a small "Sign out" link to it.`;
  const handler = HANDLER.exec(body)?.[1];
  if (handler !== undefined) return `The home page has an ${handler.toLowerCase()} attribute, which the browser blocks. Attach handlers with addEventListener in the script that carries the nonce.`;
  if (SCRIPT_WITHOUT_NONCE.test(body)) return 'The home page has a script without the response\'s nonce, which the browser blocks. Put the code in `<script nonce="${c.get("secureHeadersNonce")}">`.';
  return null;
}

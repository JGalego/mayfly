import { ContractViolation } from "../core/contract-violation.ts";
import { parseProposedName } from "../core/manifest.ts";
import type { Edit } from "./edits.ts";

/** The whole of routes.ts, or edits to the routes.ts there is. */
export type Code = { readonly routes: string } | { readonly edits: readonly Edit[] };

export type Parsed = { readonly ok: true; readonly name: string; readonly code: Code; readonly summary: string } | { readonly ok: false; readonly problem: string };

// Models dress the line up: `Name:`, `**name:**`, the name in backticks.
const NAME_LINE = /^[*_\s]*name[*_\s]*:[*_\s]*`?([^`\n]*?)`?[*_\s]*$/im;
// A fence opens with three or more backticks and any language, or none, and closes with a line of at least as many alone.
const FENCE = /^(`{3,})[ \t]*([\w+-]*)[ \t]*$/;
const EDIT = /^<{7} SEARCH\n([\s\S]*?)^={7}\n([\s\S]*?)^>{7} REPLACE$/gm;

/**
 * Reads a model's reply, or says what is wrong with it in words the model can act on. A change keeps its app's name, so it
 * needs no name line.
 */
export function parseReply(raw: string, { named = true }: { readonly named?: boolean } = {}): Parsed {
  const reply = raw.replace(/\r\n?/g, "\n");
  const name = nameIn(reply);
  if (named && name === undefined) return problem("The reply has no `name:` line.");
  const nameProblem = named ? problemWithName(name ?? "") : undefined;
  if (nameProblem !== undefined) return problem(nameProblem);
  // Edits come first: a model sometimes fences them as if they were code.
  const edits = [...reply.matchAll(EDIT)];
  const lastEdit = edits.at(-1);
  if (lastEdit !== undefined) {
    const code = { edits: edits.map(([, search = "", replace = ""]) => ({ search, replace })) };
    return { ok: true, name: name ?? "", code, summary: tidied(reply.slice((lastEdit.index ?? 0) + lastEdit[0].length)) };
  }
  // The last block: a model may quote a snippet before the whole file.
  const block = blocksIn(reply).at(-1);
  if (block === undefined) return problem("The reply has no complete ```ts block with the whole of routes.ts, and no edits.");
  return { ok: true, name: name ?? "", code: { routes: block.code }, summary: tidied(reply.slice(block.end)) };
}

/** The name as given, tidied: lowercase, with hyphens for spaces. */
function nameIn(reply: string): string | undefined {
  const given = NAME_LINE.exec(reply)?.[1]?.trim();
  return given === undefined || given === "" ? undefined : given.toLowerCase().replace(/[\s_]+/g, "-");
}

interface Block {
  readonly code: string;
  /** Where the text after its closing fence starts. */
  readonly end: number;
}

/** The fenced blocks in a reply, in order, as Markdown reads them: one that's never closed isn't one. */
function blocksIn(reply: string): Block[] {
  const blocks: Block[] = [];
  let open: { readonly fence: string; readonly from: number } | undefined;
  let at = 0;
  for (const line of reply.split("\n")) {
    const next = at + line.length + 1;
    const fence = FENCE.exec(line);
    if (open === undefined && fence !== null) open = { fence: fence[1] ?? "", from: next };
    else if (open !== undefined && fence !== null && fence[2] === "" && (fence[1] ?? "").length >= open.fence.length) {
      blocks.push({ code: reply.slice(open.from, at), end: Math.min(next, reply.length) });
      open = undefined;
    }
    at = next;
  }
  return blocks;
}

// What follows the code is for the person. Without it the app still works, so it is never a problem.
function tidied(after: string): string {
  return after.replace(/^\s*```\s*/, "").trim();
}

function problemWithName(name: string): string | undefined {
  try {
    parseProposedName(name);
    return undefined;
  } catch (error) {
    if (error instanceof ContractViolation) return `The name is not usable: ${error.message}.`;
    throw error;
  }
}

function problem(text: string): Parsed {
  return { ok: false, problem: text };
}

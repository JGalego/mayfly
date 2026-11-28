/** A change to code: the exact lines to find, and the lines to put in their place. */
export interface Edit {
  readonly search: string;
  readonly replace: string;
}

export type Applied = { readonly ok: true; readonly routes: string } | { readonly ok: false; readonly problem: string };

/**
 * Applies edits in order. Each must match exactly one place, so an edit never lands somewhere the model did not mean, and
 * each is sent once, since one that adds lines would add them twice.
 */
export function applyEdits(routes: string, edits: readonly Edit[]): Applied {
  let result = routes;
  for (const [index, { search, replace }] of edits.entries()) {
    if (search.trim() === "") return { ok: false, problem: `The SEARCH lines of edit ${index + 1} are empty. Copy the lines to replace from routes.ts.` };
    const same = edits.findIndex((other) => other.search === search && other.replace === replace);
    if (same < index) return { ok: false, problem: `Edit ${index + 1} repeats edit ${same + 1}. Send each edit once.` };
    const matches = placesOf(search, result);
    if (matches !== 1) return { ok: false, problem: problemWith(index + 1, matches) };
    // A function, so a "$" in the code is never read as a replacement pattern.
    result = result.replace(search, () => replace);
  }
  return { ok: true, routes: result };
}

/** How many places the lines match, overlapping ones included. */
function placesOf(search: string, routes: string): number {
  let places = 0;
  for (let at = routes.indexOf(search); at !== -1; at = routes.indexOf(search, at + 1)) places++;
  return places;
}

function problemWith(edit: number, matches: number): string {
  if (matches === 0) return `The SEARCH lines of edit ${edit} are not in routes.ts. Copy them exactly as they are, indentation included.`;
  return `The SEARCH lines of edit ${edit} appear ${matches} times in routes.ts. Include more lines around them, so they match one place.`;
}

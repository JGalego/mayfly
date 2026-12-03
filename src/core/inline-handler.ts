// A handler in an attribute, which the page's policy stops the browser running. The trial sees only the home page of an app
// with no records, so one in a list item would pass it: this looks in the code too.
const EVENTS = "click|dblclick|contextmenu|change|input|invalid|select|submit|reset|focus|focusin|focusout|blur|keydown|keyup|keypress|mousedown|mouseup|mousemove|mouseover|mouseout|mouseenter|mouseleave|pointerdown|pointerup|pointermove|pointerenter|pointerleave|touchstart|touchend|touchmove|drag|dragstart|dragend|dragover|dragenter|dragleave|drop|copy|cut|paste|load|error|scroll|toggle|close|cancel";
// Written as HTML writes it, against its value, which sets it apart from a variable or a property of that name.
const IN_CODE = new RegExp(`\\s(on(?:${EVENTS}))=(?=["'\\\\]|\\$\\{)`, "i");

export const HANDLER_ADVICE = "Attach handlers with addEventListener in the script that carries the nonce.";

/** Why the code writes a handler the browser blocks, in words for the model to fix it, or null when it writes none. */
export function inlineHandlerProblem(routes: string): string | null {
  const handler = IN_CODE.exec(routes)?.[1];
  return handler === undefined ? null : `routes.ts has an ${handler.toLowerCase()} attribute, which the browser blocks. ${HANDLER_ADVICE}`;
}

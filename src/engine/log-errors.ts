import type { FileData } from "./attachments.ts";

const ERROR_LEVELS = new Set(["error", "fatal"]);

/**
 * The errors an app logged, as the JSON it wrote, each once where it last appeared, the latest few. Without the time, and
 * without the path, which anyone who can open the app chooses.
 */
export function errorsIn(lines: readonly string[], most = 10): string[] {
  const errors = lines.flatMap((line) => {
    // Podman puts the time it read the line first.
    const written = line.slice(line.indexOf(" ") + 1);
    try {
      const { time: _time, path: _path, ...fields } = JSON.parse(written) as Record<string, unknown>;
      return ERROR_LEVELS.has(String(fields.level)) ? [JSON.stringify(fields)] : [];
    } catch {
      return [];
    }
  });
  return errors.filter((error, at) => errors.lastIndexOf(error) === at).slice(-most);
}

/** The errors as a file attached to the request: the conversation shows the owner what goes to the model, and the model reads it fenced. */
export function errorsFile(errors: readonly string[]): FileData {
  return { name: ERRORS_FILE, type: "text/plain", data: new TextEncoder().encode(`${errors.join("\n")}\n`) };
}

export const ERRORS_FILE = "errors.txt";

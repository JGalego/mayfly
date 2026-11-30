import { ContractViolation } from "./contract-violation.ts";
import { requireMatch, type Rule } from "./rules.ts";

/** Who may use an app. Lives outside the app; the auth proxy enforces it. */
export interface Policy {
  readonly roles: readonly string[];
}

const ROLE: Rule = {
  subject: "role",
  // The proxy splits roles on commas, and its settings list them in YAML, so each must be a plain token: one that starts with a
  // letter, digit or '_' may hold '@' and '+' too, as an email does.
  pattern: /^\w[\w.:@+-]*$/,
  description: "letters, digits, '_', '.', ':', '@', '+' or '-', starting with a letter, digit or '_'",
};

/** Whether a role is one the proxy takes as it is. */
export function isRole(role: string): boolean {
  return ROLE.pattern.test(role);
}

/** The roles the proxy lets in, as it takes them. Never none, which the proxy would read as everyone. */
export function allowedRoles({ roles }: Policy): string {
  if (roles.length === 0) throw new ContractViolation("policy roles must be a non-empty list");
  return roles.map((role) => requireMatch(role, ROLE)).join(",");
}

/**
 * The line worth showing from a `failed` event's `detail` (glossary **Failure cause**): the first
 * line that starts with `error:` or `fatal:` once trimmed, else the first non-empty line, else
 * nothing. A campaign merge failure's detail is git's stdout then stderr, so its first line can be
 * noise ("Updating 1a2b..3c4d"). It imports nothing, so the leaf `dashboard-event-text.ts` can
 * call it without closing a cycle through the campaign fold.
 */
export function failureDetailLine(detail: string | undefined): string | undefined {
  const lines = (detail ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.find((line) => line.startsWith("error:") || line.startsWith("fatal:")) ?? lines[0];
}

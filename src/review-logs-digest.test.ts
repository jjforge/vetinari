import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const digest = join(import.meta.dirname, "..", "skills", "review-logs", "digest.sh");

/** The digest's block under `heading`, up to the next blank line. */
const section = (out: string, heading: string): string[] => {
  const lines = out.split("\n");
  const start = lines.findIndex((l) => l.startsWith(heading));
  assert.ok(start >= 0, `no "${heading}" section in:\n${out}`);
  const rest = lines.slice(start + 1);
  return rest.slice(0, rest.indexOf("") === -1 ? rest.length : rest.indexOf(""));
};

test("the digest's hotspots count one file across host-sandbox tasks, from both tool paths and merge commits (#762)", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "review-logs-digest-")));
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  mkdirSync(join(root, "App"));
  writeFileSync(join(root, "App", "Shared.swift"), "a\n\n\n\nb\n");
  git("add", ".");
  git("commit", "-q", "-m", "init");
  // Two tasks each change App/Shared.swift (different lines) and are merged the way a campaign merges.
  for (const [id, from, to] of [
    ["1", "a\n", "A\n"],
    ["2", "b\n", "B\n"],
  ] as const) {
    git("checkout", "-q", "-b", `agent/${id}`, "main~0");
    const file = join(root, "App", "Shared.swift");
    const text = execFileSync("cat", [file], { encoding: "utf8" });
    writeFileSync(file, text.replace(from, to));
    writeFileSync(join(root, "App", `Only${id}.swift`), id);
    git("add", ".");
    git("commit", "-q", "-m", `task ${id}`);
    git("checkout", "-q", "main");
    git("merge", "-q", "--no-ff", "-m", `campaign: merge agent/${id}`, `agent/${id}`);
  }
  // Host-sandbox activity: each task reads the file through its own worktree's absolute path.
  const logs = join(root, ".vetinari.local", "logs");
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(logs, "orchestrator.jsonl"), "");
  for (const id of ["1", "2"]) {
    const path = join(root, ".vetinari.local", "worktrees", `agent-${id}`, "App", "Shared.swift");
    const rows = [
      { ts: "2026-11-27T01:00:00.000Z", taskId: id, event: "tool", name: "Read", path },
      { ts: "2026-11-27T01:01:00.000Z", taskId: id, event: "tool", name: "Edit", path },
    ];
    writeFileSync(join(logs, `activity-${id}.jsonl`), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  }

  const out = execFileSync("bash", [digest, root], { encoding: "utf8" });

  assert.deepEqual(section(out, "## hotspot files read and edited"), ["2\t2\tApp/Shared.swift"]);
  assert.deepEqual(section(out, "## hotspot files changed"), ["2\tApp/Shared.swift", "1\tApp/Only1.swift", "1\tApp/Only2.swift"]);
});

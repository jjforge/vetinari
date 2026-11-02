// The line a `failed` event's detail is shown by: an `error:`/`fatal:` line over git's noise.
import test from "node:test";
import assert from "node:assert/strict";
import { failureDetailLine } from "./failure-detail.ts";

test("failureDetailLine picks the error: line out of a merge failure's git output", () => {
  assert.equal(
    failureDetailLine("Updating 1a2b..3c4d\nerror: Your local changes to the following files would be overwritten by merge:\n\tsrc/a.ts"),
    "error: Your local changes to the following files would be overwritten by merge:",
  );
  assert.equal(failureDetailLine("Updating 1a2b..3c4d\n  fatal: not a git repository\n"), "fatal: not a git repository");
});

test("failureDetailLine falls back to the first non-empty line, and to nothing for an empty detail", () => {
  assert.equal(failureDetailLine("\n  \n  gate exited 1  \nmore"), "gate exited 1");
  assert.equal(failureDetailLine(undefined), undefined);
  assert.equal(failureDetailLine(""), undefined);
  assert.equal(failureDetailLine(" \n\t\n"), undefined);
});

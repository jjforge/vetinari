import test from "node:test";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import type { ResolvedConfig } from "./config.ts";
import {
  answerParked,
  clearParked,
  clearParkedForTasks,
  clearParkedIn,
  enqueueOutbound,
  hasParked,
  isAnswered,
  listOutbox,
  listOutboxIn,
  listParked,
  listParkedIn,
  markOutboundSent,
  outboxDirOf,
  park,
  readParked,
  scanParked,
  setParkedMessageId,
  unreadableParkedRefusal,
  writeParkedRecord,
} from "./state.ts";
import { memoryLogger } from "./log.ts";
import { Refusal } from "./refusal.ts";
import { withEnv } from "./test-support.ts";
import { awaitReadyBarrier } from "./spawn-barrier.test-support.ts";

const cfgFor = (dir: string): ResolvedConfig =>
  ({
    project: "demo",
    image: "img",
    baseBranch: "main",
    branchPrefix: "agent/",
    gates: [{ cmd: "true" }],
    maxTurns: 6,
    idleTimeoutSeconds: 600,
    stateDir: dir,
    parkedDir: join(dir, "parked"),
    logFile: join(dir, "logs", "orchestrator.jsonl"),
    promptFile: "prompt.md",
    fetchTask: (id: string) => id,
    log: memoryLogger(),
  }) as unknown as ResolvedConfig;

const parkFixture = (dir: string, taskId: string) =>
  writeFileSync(
    join(dir, "parked", `${taskId}.json`),
    JSON.stringify({ taskId, parkedAt: "now", reason: "question", branch: `agent/${taskId}`, sessionId: "s", question: "Need a choice." }),
  );

const parkFixtureNoSession = (dir: string, taskId: string) =>
  writeFileSync(
    join(dir, "parked", `${taskId}.json`),
    JSON.stringify({ taskId, parkedAt: "now", reason: "question", branch: `agent/${taskId}`, question: "Need a choice." }),
  );

test("readParked returns the record and, by default, requires a sessionId to resume", () => {
  const dir = join(tmpdir(), `vetinari-read-parked-${Date.now()}`);
  mkdirSync(join(dir, "parked"), { recursive: true });
  parkFixture(dir, "101");

  const rec = readParked(cfgFor(dir), "101");
  assert.equal(rec.sessionId, "s");
  assert.equal(rec.question, "Need a choice.");
});

// A record torn by a power loss: zero bytes, truncated JSON, or a parse that is not an object.
const TORN_RECORDS = ["", '{"taskId": "7", "reas', "null"];

const assertRefusesTornRecord = (fn: () => unknown, path: string) =>
  assert.throws(fn, (e: unknown) => {
    assert.ok(e instanceof Refusal, `expected a Refusal, got ${String(e)}`);
    assert.ok(e.message.includes(path), `the message names the record: ${e.message}`);
    assert.ok(e.message.includes("vetinari redrive"), `the message names the campaign recovery: ${e.message}`);
    assert.ok(e.message.includes("vetinari run 7"), `the message names the standalone recovery: ${e.message}`);
    return true;
  });

const tornRecordDir = (content: string) => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-torn-record-"));
  mkdirSync(join(dir, "parked"), { recursive: true });
  const path = join(dir, "parked", "7.json");
  writeFileSync(path, content);
  return { dir, path };
};

test("readParked refuses a torn record with a Refusal naming the file and the recovery, with or without requireSession", () => {
  for (const content of TORN_RECORDS) {
    const { dir, path } = tornRecordDir(content);
    assertRefusesTornRecord(() => readParked(cfgFor(dir), "7"), path);
    assertRefusesTornRecord(() => readParked(cfgFor(dir), "7", { requireSession: false }), path);
  }
});

test("readParked on a missing record does not throw a Refusal", () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-read-missing-"));
  mkdirSync(join(dir, "parked"), { recursive: true });
  assert.throws(
    () => readParked(cfgFor(dir), "7"),
    (e: unknown) => !(e instanceof Refusal),
  );
});

test("readParked throws by default when a record has no sessionId — a resumable resume cannot proceed", () => {
  const dir = join(tmpdir(), `vetinari-read-parked-nosession-${Date.now()}`);
  mkdirSync(join(dir, "parked"), { recursive: true });
  parkFixtureNoSession(dir, "101");

  assert.throws(() => readParked(cfgFor(dir), "101"), /no sessionId/);
});

test("readParked tolerates an absent sessionId when requireSession is false — the non-resumable answer path", () => {
  const dir = join(tmpdir(), `vetinari-read-parked-optional-${Date.now()}`);
  mkdirSync(join(dir, "parked"), { recursive: true });
  parkFixtureNoSession(dir, "101");

  const rec = readParked(cfgFor(dir), "101", { requireSession: false });
  assert.equal(rec.sessionId, undefined);
  assert.equal(rec.question, "Need a choice.");
});

test("answerParked writes the answer and answeredAt into the record, keeping it (and its tgMessageId)", async () => {
  const dir = join(tmpdir(), `vetinari-answer-parked-${Date.now()}`);
  mkdirSync(join(dir, "parked"), { recursive: true });
  await park(cfgFor(dir), { taskId: "555", reason: "question", sessionId: "s", branch: "agent/555", question: "Which approach?" });
  setParkedMessageId(join(dir, "parked"), "555", 909);

  assert.equal(isAnswered(cfgFor(dir), "555"), false, "an un-answered park is not answered");
  answerParked(cfgFor(dir), "555", "use approach A");

  const rec = readParked(cfgFor(dir), "555");
  assert.equal(rec.answer, "use approach A", "the answer text is written into the record");
  assert.ok(rec.answeredAt, "an answeredAt marker is stamped");
  assert.equal(rec.tgMessageId, 909, "the announce guard is kept so the gateway does not re-announce");
  assert.equal(rec.sessionId, "s", "the session id is kept so a resumable answer can resume");
  assert.equal(rec.question, "Which approach?", "the question is kept");
  assert.equal(isAnswered(cfgFor(dir), "555"), true, "the record now reads answered");
});

test("isAnswered is false for a record with no answer and for a missing record", () => {
  const dir = join(tmpdir(), `vetinari-is-answered-${Date.now()}`);
  mkdirSync(join(dir, "parked"), { recursive: true });
  parkFixture(dir, "606");
  assert.equal(isAnswered(cfgFor(dir), "606"), false, "a parked-but-unanswered record is not answered");
  assert.equal(isAnswered(cfgFor(dir), "999"), false, "a record that is not on disk is not answered");
});

test("isAnswered refuses a torn record with a Refusal naming the file and the recovery", () => {
  for (const content of TORN_RECORDS) {
    const { dir, path } = tornRecordDir(content);
    assertRefusesTornRecord(() => isAnswered(cfgFor(dir), "7"), path);
  }
});

test("answerParked refuses a torn record and writes nothing to it", () => {
  for (const content of TORN_RECORDS) {
    const { dir, path } = tornRecordDir(content);
    assertRefusesTornRecord(() => answerParked(cfgFor(dir), "7", "use approach A"), path);
    assert.equal(readFileSync(path, "utf8"), content, "the torn record's bytes are unchanged");
  }
});

test("a torn record still exists for hasParked and a valid record without a session still throws a plain Error", () => {
  const { dir } = tornRecordDir("");
  assert.equal(hasParked(cfgFor(dir), "7"), true, "hasParked stays an existence check");

  parkFixtureNoSession(dir, "101");
  assert.throws(
    () => readParked(cfgFor(dir), "101"),
    (e: unknown) => e instanceof Error && !(e instanceof Refusal) && /no sessionId/.test(e.message),
  );
});

test("clearParkedForTasks removes only parked records for completed wave tasks", () => {
  const dir = join(tmpdir(), `vetinari-clear-parked-${Date.now()}`);
  mkdirSync(join(dir, "parked"), { recursive: true });
  parkFixture(dir, "101");
  parkFixture(dir, "102");
  parkFixture(dir, "201");

  clearParkedForTasks(cfgFor(dir), ["101", "102"]);

  assert.deepEqual(
    listParked(cfgFor(dir)).map((p) => p.taskId),
    ["201"],
  );
});

test("park writes its record silently — the gateway is the only sender, so park never calls Telegram", async () => {
  const dir = join(tmpdir(), `vetinari-park-silent-${Date.now()}`);
  mkdirSync(join(dir, "parked"), { recursive: true });

  // Telegram fully configured in the orchestrator env: park must STILL not send.
  const savedFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls++;
    return { json: async () => ({ ok: true, result: { message_id: 7 } }), status: 200 } as unknown as Response;
  }) as typeof fetch;

  try {
    await withEnv({ VETINARI_TELEGRAM_BOT_TOKEN: "tok", VETINARI_TELEGRAM_CHAT_ID: "chat" }, () =>
      park(cfgFor(dir), { taskId: "301", reason: "question", sessionId: "s", branch: "agent/301", question: "Need a choice." }),
    );
  } finally {
    globalThis.fetch = savedFetch;
  }

  assert.equal(fetchCalls, 0, "park must not send to Telegram");
  const rec = listParked(cfgFor(dir)).find((p) => p.taskId === "301");
  assert.ok(rec, "the record is written");
  assert.equal(rec!.tgMessageId, undefined, "no message id yet — the gateway announces and fills it in");
});

test("park() writes the record and logs the event but prints no banner — the run loop owns the terminal banner now (#355)", async () => {
  const dir = join(tmpdir(), `vetinari-park-stopped-${Date.now()}`);
  mkdirSync(join(dir, "parked"), { recursive: true });

  const lines: string[] = [];
  const realLog = console.log;
  console.log = (...a: unknown[]) => lines.push(a.join(" "));
  try {
    await park(cfgFor(dir), {
      taskId: "701",
      reason: "stopped",
      detail: "SIGINT",
      sessionId: "s",
      branch: "agent/701",
      question: "Stopped.",
    });
    assert.equal(lines.length, 0, "park() prints nothing — the banner moved to the run loop's parked paths (#355)");
  } finally {
    console.log = realLog;
  }
});

test("writeParkedRecord writes the record only — no event log, no Telegram, no console notice", () => {
  const dir = join(tmpdir(), `vetinari-write-record-${Date.now()}`);
  mkdirSync(join(dir, "parked"), { recursive: true });
  const cfg = cfgFor(dir);

  writeParkedRecord(cfg, {
    taskId: "B",
    reason: "conflict",
    detail: "CONFLICT (content): Merge conflict in f.txt",
    branch: "agent/B",
    question: "Merge conflict on agent/B — resolve on the base, then redrive.",
  });

  const rec = listParked(cfg).find((p) => p.taskId === "B");
  assert.ok(rec, "the record is written to disk");
  assert.equal(rec!.reason, "conflict");
  assert.equal(rec!.detail, "CONFLICT (content): Merge conflict in f.txt");
  assert.equal(rec!.branch, "agent/B");
  assert.ok(rec!.parkedAt, "parkedAt is stamped");
  // Write-only: it is not the parking transition, so it logs no `parked` event.
  assert.deepEqual((cfg.log as any).events ?? [], [], "no event is logged");
});

test("setParkedMessageId stamps the announced message id into an existing parked record", async () => {
  const dir = join(tmpdir(), `vetinari-stamp-${Date.now()}`);
  mkdirSync(join(dir, "parked"), { recursive: true });
  await park(cfgFor(dir), { taskId: "410", reason: "question", sessionId: "s", branch: "agent/410", question: "?" });

  setParkedMessageId(join(dir, "parked"), "410", 4242);

  const rec = listParkedIn(join(dir, "parked")).find((p) => p.taskId === "410");
  assert.equal(rec?.tgMessageId, 4242);
});

test("setParkedMessageId leaves an already-cleared record alone", () => {
  const dir = join(tmpdir(), `vetinari-stamp-gone-${Date.now()}`);
  mkdirSync(join(dir, "parked"), { recursive: true });

  // No throw for a record that was answered and cleared before the stamp landed.
  setParkedMessageId(join(dir, "parked"), "999", 7);

  assert.deepEqual(listParkedIn(join(dir, "parked")), []);
});

test("listParked skips an unparseable record and logs it as parked-record-unreadable, naming the file", () => {
  const dir = join(tmpdir(), `vetinari-list-torn-${Date.now()}`);
  mkdirSync(join(dir, "parked"), { recursive: true });
  parkFixture(dir, "101");
  writeFileSync(join(dir, "parked", "bad.json"), '{ "taskId": "1');
  const logger = memoryLogger();

  const recs = listParked(cfgFor(dir), logger);

  assert.deepEqual(
    recs.map((r) => r.taskId),
    ["101"],
  );
  assert.deepEqual(
    logger.events.map((e) => [e.event, (e as { file?: string }).file]),
    [["parked-record-unreadable", join(dir, "parked", "bad.json")]],
  );
});

test("scanParked lists a torn record's task id as unreadable, keeps it out of records, and logs it", () => {
  for (const content of TORN_RECORDS) {
    const { dir, path } = tornRecordDir(content);
    parkFixture(dir, "101");
    const logger = memoryLogger();

    const scan = scanParked(cfgFor(dir), logger);

    assert.deepEqual(
      scan.records.map((r) => r.taskId),
      ["101"],
      JSON.stringify(content),
    );
    assert.deepEqual(scan.unreadable, [{ taskId: "7", path }], JSON.stringify(content));
    assert.deepEqual(
      logger.events.map((e) => [e.event, (e as { file?: string }).file]),
      [["parked-record-unreadable", path]],
      JSON.stringify(content),
    );
  }
});

test("unreadableParkedRefusal is the Refusal a torn record's read throws", () => {
  const { dir, path } = tornRecordDir("");
  assertRefusesTornRecord(() => {
    throw unreadableParkedRefusal(path, "7");
  }, path);
  assert.throws(
    () => isAnswered(cfgFor(dir), "7"),
    (e: unknown) => e instanceof Refusal && e.message === unreadableParkedRefusal(path, "7").message,
  );
});

let outboxCounter = 0;
const outboxDir = () => join(tmpdir(), `vetinari-outbox-${Date.now()}-${outboxCounter++}`);

test("enqueueOutbound writes a category-tagged outbound record the gateway can drain", () => {
  const dir = outboxDir();

  enqueueOutbound(cfgFor(dir), { category: "progress", event: "wave-start", text: "batch 1 started" });

  const recs = listOutboxIn(outboxDirOf(dir));
  assert.equal(recs.length, 1);
  assert.equal(recs[0].category, "progress");
  assert.equal(recs[0].event, "wave-start");
  assert.equal(recs[0].text, "batch 1 started");
  assert.equal(recs[0].sentAt, undefined, "a fresh record is unsent");
  assert.ok(recs[0].id, "every record carries an id");
});

test("enqueueOutbound records an eventless category and keeps event undefined", () => {
  const dir = outboxDir();

  enqueueOutbound(cfgFor(dir), { category: "finding", text: "filed 2 findings" });

  const recs = listOutbox(cfgFor(dir));
  assert.equal(recs.length, 1);
  assert.equal(recs[0].category, "finding");
  assert.equal(recs[0].event, undefined);
});

test("enqueueOutbound keeps concurrent records distinct — no id collision within a tick", () => {
  const dir = outboxDir();

  for (let i = 0; i < 5; i++) enqueueOutbound(cfgFor(dir), { category: "progress", text: `msg ${i}` });

  const recs = listOutboxIn(outboxDirOf(dir));
  assert.equal(recs.length, 5, "five enqueues leave five records");
  assert.equal(new Set(recs.map((r) => r.id)).size, 5, "ids are unique");
});

test("markOutboundSent stamps a record sent-in-place so it is never routed twice", () => {
  const dir = outboxDir();
  enqueueOutbound(cfgFor(dir), { category: "success", event: "green", text: "GREEN on 26" });
  const [rec] = listOutboxIn(outboxDirOf(dir));

  markOutboundSent(outboxDirOf(dir), rec.id, "ops");

  const [after] = listOutboxIn(outboxDirOf(dir));
  assert.equal(after.id, rec.id);
  assert.ok(after.sentAt, "sentAt is stamped");
  assert.equal(after.destination, "ops", "the resolved destination is recorded");
});

test("markOutboundSent leaves an already-cleared record alone", () => {
  const dir = outboxDir();
  mkdirSync(outboxDirOf(dir), { recursive: true });

  // No throw for a record cleared (archived) before the mark landed.
  markOutboundSent(outboxDirOf(dir), "gone", "ops");

  assert.deepEqual(listOutboxIn(outboxDirOf(dir)), []);
});

test("listParkedIn skips a zero-byte record and logs it as parked-record-unreadable, naming the file", () => {
  const dir = join(tmpdir(), `vetinari-list-in-empty-${Date.now()}`);
  mkdirSync(join(dir, "parked"), { recursive: true });
  parkFixture(dir, "102");
  writeFileSync(join(dir, "parked", "bad.json"), "");
  const logger = memoryLogger();

  const recs = listParkedIn(join(dir, "parked"), logger);

  assert.deepEqual(
    recs.map((r) => r.taskId),
    ["102"],
  );
  assert.deepEqual(
    logger.events.map((e) => [e.event, (e as { file?: string }).file]),
    [["parked-record-unreadable", join(dir, "parked", "bad.json")]],
  );
});

test("listParkedIn skips a record whose JSON is not an object and logs it as parked-record-unreadable", () => {
  const dir = join(tmpdir(), `vetinari-list-in-non-object-${Date.now()}`);
  mkdirSync(join(dir, "parked"), { recursive: true });
  writeFileSync(join(dir, "parked", "null.json"), "null");
  writeFileSync(join(dir, "parked", "num.json"), "42");
  parkFixture(dir, "105");
  const logger = memoryLogger();

  const recs = listParkedIn(join(dir, "parked"), logger);

  assert.deepEqual(
    recs.map((r) => r.taskId),
    ["105"],
  );
  assert.deepEqual(logger.events.map((e) => [e.event, (e as { file?: string }).file, (e as { error?: string }).error]).sort(), [
    ["parked-record-unreadable", join(dir, "parked", "null.json"), "not an object"],
    ["parked-record-unreadable", join(dir, "parked", "num.json"), "not an object"],
  ]);
});

test("neither parked lister returns a temp file stranded by a crashed atomic write", () => {
  const dir = join(tmpdir(), `vetinari-list-stranded-${Date.now()}`);
  mkdirSync(join(dir, "parked"), { recursive: true });
  parkFixture(dir, "103");
  writeFileSync(join(dir, "parked", "104.json.4321.tmp"), '{ "taskId": "104"');
  const logger = memoryLogger();

  assert.deepEqual(
    listParked(cfgFor(dir), logger).map((r) => r.taskId),
    ["103"],
  );
  assert.deepEqual(
    listParkedIn(join(dir, "parked"), logger).map((r) => r.taskId),
    ["103"],
  );
  assert.deepEqual(logger.events, [], "a stranded temp is not even read");
});

test("the parked writers leave only <id>.json records behind, each parsing with its fields", async () => {
  const dir = join(tmpdir(), `vetinari-park-writers-${Date.now()}`);
  mkdirSync(join(dir, "parked"), { recursive: true });
  await park(cfgFor(dir), { taskId: "201", reason: "question", sessionId: "s", branch: "agent/201", question: "?" });
  writeParkedRecord(cfgFor(dir), {
    taskId: "202",
    reason: "conflict",
    branch: "agent/202",
    question: "Merge conflict.",
    detail: "both modified",
  });
  setParkedMessageId(join(dir, "parked"), "201", 77);
  answerParked(cfgFor(dir), "201", "go with A");

  assert.deepEqual(readdirSync(join(dir, "parked")).sort(), ["201.json", "202.json"]);
  const a = JSON.parse(readFileSync(join(dir, "parked", "201.json"), "utf8"));
  assert.equal(a.tgMessageId, 77);
  assert.equal(a.answer, "go with A");
  assert.equal(a.question, "?");
  const b = JSON.parse(readFileSync(join(dir, "parked", "202.json"), "utf8"));
  assert.equal(b.reason, "conflict");
  assert.equal(b.detail, "both modified");
});

test("listOutboxIn skips a zero-byte record and logs it as outbox-record-unreadable, naming the file", () => {
  const dir = outboxDir();
  enqueueOutbound(cfgFor(dir), { category: "progress", event: "wave-start", text: "batch 1 started" });
  writeFileSync(join(outboxDirOf(dir), "bad.json"), "");
  const logger = memoryLogger();

  const recs = listOutboxIn(outboxDirOf(dir), logger);

  assert.deepEqual(
    recs.map((r) => r.text),
    ["batch 1 started"],
  );
  assert.deepEqual(
    logger.events.map((e) => [e.event, (e as { file?: string }).file]),
    [["outbox-record-unreadable", join(outboxDirOf(dir), "bad.json")]],
  );
});

test("the outbox writers leave only <id>.json records behind, each round-tripping with its fields", () => {
  const dir = outboxDir();
  enqueueOutbound(cfgFor(dir), { category: "success", event: "green", text: "GREEN on 26" });
  enqueueOutbound(cfgFor(dir), { category: "finding", text: "filed 2 findings" });
  const first = listOutboxIn(outboxDirOf(dir)).find((r) => r.text === "GREEN on 26")!;
  markOutboundSent(outboxDirOf(dir), first.id, "ops");

  const files = readdirSync(outboxDirOf(dir));
  assert.equal(files.length, 2);
  assert.ok(
    files.every((f) => /^[0-9a-f-]+\.json$/.test(f)),
    `only record files remain: ${files}`,
  );
  const recs = listOutboxIn(outboxDirOf(dir));
  const sent = recs.find((r) => r.id === first.id);
  assert.ok(sent?.sentAt, "sentAt is stamped");
  assert.equal(sent?.destination, "ops");
  const unsent = recs.find((r) => r.id !== first.id);
  assert.equal(unsent?.text, "filed 2 findings");
  assert.equal(unsent?.sentAt, undefined);
});

test("a failed markOutboundSent rewrite leaves the prior record byte-identical — never torn", () => {
  const dir = outboxDir();
  enqueueOutbound(cfgFor(dir), { category: "success", event: "green", text: "GREEN on 26" });
  const [rec] = listOutboxIn(outboxDirOf(dir));
  const path = join(outboxDirOf(dir), `${rec.id}.json`);
  const before = readFileSync(path);
  mkdirSync(`${path}.${process.pid}.tmp`);

  assert.throws(() => markOutboundSent(outboxDirOf(dir), rec.id, "ops"), { code: "EISDIR" });

  assert.deepEqual(readFileSync(path), before);
});

test("listOutboxIn lists records enqueued in the same millisecond in enqueue order", (t) => {
  const dir = outboxDir();
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-01-01T00:00:00.000Z") });
  for (let i = 0; i < 20; i++) enqueueOutbound(cfgFor(dir), { category: "progress", text: `msg ${i}` });

  assert.deepEqual(
    listOutboxIn(outboxDirOf(dir)).map((r) => r.text),
    Array.from({ length: 20 }, (_, i) => `msg ${i}`),
  );
});

// A task id is joined into the parked-record path, so one that could leave `parkedDir` must be
// refused before any read, write or delete — `answer ../../routing` once rewrote a sibling file.
const unsafeTaskIds = ["../x", "a/b", "a\\b", "..", ""];

const escapeFixture = () => {
  const dir = join(tmpdir(), `vetinari-unsafe-id-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(join(dir, "parked"), { recursive: true });
  const sibling = join(dir, "x.json");
  const original = JSON.stringify({ taskId: "x", parkedAt: "now", reason: "question", branch: "agent/x", sessionId: "s", question: "?" });
  writeFileSync(sibling, original);
  return { dir, sibling, original };
};

const parkedPathUsers: Record<string, (dir: string, taskId: string) => unknown> = {
  answerParked: (dir, taskId) => answerParked(cfgFor(dir), taskId, "pwned"),
  hasParked: (dir, taskId) => hasParked(cfgFor(dir), taskId),
  readParked: (dir, taskId) => readParked(cfgFor(dir), taskId, { requireSession: false }),
  isAnswered: (dir, taskId) => isAnswered(cfgFor(dir), taskId),
  clearParked: (dir, taskId) => clearParked(cfgFor(dir), taskId),
  writeParkedRecord: (dir, taskId) => writeParkedRecord(cfgFor(dir), { taskId, reason: "question", branch: "agent/x", question: "pwned" }),
  setParkedMessageId: (dir, taskId) => setParkedMessageId(join(dir, "parked"), taskId, 1),
};

for (const [name, call] of Object.entries(parkedPathUsers)) {
  for (const taskId of [...unsafeTaskIds, "x\0"]) {
    test(`${name} refuses the unsafe task id ${JSON.stringify(taskId)} and leaves a file beside parkedDir unchanged`, () => {
      const { dir, sibling, original } = escapeFixture();
      assert.throws(() => call(dir, taskId), /unsafe task id/);
      assert.equal(readFileSync(sibling, "utf8"), original, "the sibling record is neither rewritten nor deleted");
    });
  }
}

for (const taskId of ["101", "#101", "A1"]) {
  test(`the parked-record functions still round-trip the safe task id ${JSON.stringify(taskId)}`, () => {
    const { dir } = escapeFixture();
    const cfg = cfgFor(dir);
    writeParkedRecord(cfg, { taskId, reason: "question", branch: `agent/${taskId}`, sessionId: "s", question: "?" });
    assert.equal(hasParked(cfg, taskId), true);
    setParkedMessageId(cfg.parkedDir, taskId, 5);
    assert.equal(isAnswered(cfg, taskId), false);
    answerParked(cfg, taskId, "go");
    const rec = readParked(cfg, taskId);
    assert.equal(rec.taskId, taskId);
    assert.equal(rec.tgMessageId, 5);
    assert.equal(rec.answer, "go");
    assert.equal(isAnswered(cfg, taskId), true);
    clearParked(cfg, taskId);
    assert.equal(hasParked(cfg, taskId), false);
  });
}

// The parked directory's one lock (#570): plant it held by a live pid with a token that is not the
// writer's, so every writer must wait on it and give up with the `parked:` error, writing nothing.
const plantHeldParkedLock = (parkedDir: string) => {
  const lock = join(parkedDir, ".lock");
  writeFileSync(lock, `${process.pid}:not-mine`);
  return lock;
};

test("every parked-record writer waits on a held parked lock and gives up without touching the record", { timeout: 60_000 }, () => {
  const dir = join(tmpdir(), `vetinari-parked-lock-held-${Date.now()}`);
  const parkedDir = join(dir, "parked");
  mkdirSync(parkedDir, { recursive: true });
  parkFixture(dir, "701");
  const recordPath = join(parkedDir, "701.json");
  const before = readFileSync(recordPath);
  const lock = plantHeldParkedLock(parkedDir);
  const lockError = (e: unknown) => e instanceof Error && e.message.includes("parked:") && e.message.includes(lock);

  const writers: [string, () => unknown][] = [
    ["answerParked", () => answerParked(cfgFor(dir), "701", "an answer")],
    ["setParkedMessageId", () => setParkedMessageId(parkedDir, "701", 77)],
    ["clearParked", () => clearParked(cfgFor(dir), "701")],
    ["clearParkedForTasks", () => clearParkedForTasks(cfgFor(dir), ["701"])],
    ["writeParkedRecord", () => writeParkedRecord(cfgFor(dir), { taskId: "701", reason: "question", branch: "agent/701", question: "?" })],
  ];
  for (const [name, write] of writers) {
    assert.throws(write, lockError, `${name} gives up with the parked lock's error`);
    assert.deepEqual(readFileSync(recordPath), before, `${name} leaves the record byte-for-byte unchanged`);
  }
});

test("with no parked directory every parked writer is a no-op that creates neither the directory nor a lock", () => {
  const dir = join(tmpdir(), `vetinari-parked-no-dir-${Date.now()}`);
  const parkedDir = join(dir, "parked");

  clearParked(cfgFor(dir), "702");
  clearParkedForTasks(cfgFor(dir), ["702", "703"]);
  clearParkedIn(parkedDir, ["702"]);
  setParkedMessageId(parkedDir, "702", 5);
  assert.equal(answerParked(cfgFor(dir), "702", "an answer"), false, "nothing to deliver to");

  assert.equal(existsSync(parkedDir), false, "no parked/ directory appears as a side effect");
});

test("setParkedMessageId on a task with no record writes nothing — a stamp never revives a cleared record", () => {
  const dir = join(tmpdir(), `vetinari-stamp-no-revive-${Date.now()}`);
  const parkedDir = join(dir, "parked");
  mkdirSync(parkedDir, { recursive: true });

  setParkedMessageId(parkedDir, "704", 9);

  assert.equal(existsSync(join(parkedDir, "704.json")), false);
});

test("answerParked on a vanished record returns false and writes nothing", () => {
  const dir = join(tmpdir(), `vetinari-answer-vanished-${Date.now()}`);
  const parkedDir = join(dir, "parked");
  mkdirSync(parkedDir, { recursive: true });

  assert.equal(answerParked(cfgFor(dir), "705", "an answer"), false);
  assert.deepEqual(readdirSync(parkedDir), [], "no record and no lock left behind");
});

test("answerParked on a present record returns true and keeps every other field", async () => {
  const dir = join(tmpdir(), `vetinari-answer-present-${Date.now()}`);
  const parkedDir = join(dir, "parked");
  await park(cfgFor(dir), { taskId: "706", reason: "question", sessionId: "s", branch: "agent/706", question: "Which?" });
  setParkedMessageId(parkedDir, "706", 31);
  const before = JSON.parse(readFileSync(join(parkedDir, "706.json"), "utf8"));

  assert.equal(answerParked(cfgFor(dir), "706", "B"), true);

  const { answer, answeredAt, ...rest } = JSON.parse(readFileSync(join(parkedDir, "706.json"), "utf8"));
  assert.equal(answer, "B");
  assert.ok(answeredAt);
  assert.deepEqual(rest, before, "every other field, tgMessageId included, is kept");
});

test("listParkedIn ignores the parked lock's own files", () => {
  const dir = join(tmpdir(), `vetinari-list-lock-files-${Date.now()}`);
  const parkedDir = join(dir, "parked");
  mkdirSync(parkedDir, { recursive: true });
  parkFixture(dir, "707");
  writeFileSync(join(parkedDir, ".lock"), `${process.pid}:abc`);
  writeFileSync(join(parkedDir, ".lock.reclaim"), `${process.pid}:abc`);
  writeFileSync(join(parkedDir, ".lock.x.tmp"), `${process.pid}:abc`);
  const logger = memoryLogger();

  const recs = listParkedIn(parkedDir, logger);

  assert.deepEqual(
    recs.map((r) => r.taskId),
    ["707"],
  );
  assert.deepEqual(logger.events, [], "no parked-record-unreadable for a lock file");
});

// Spawn real processes (through the local tsx bin, as `refusal.test.ts` does) so the parked lock is
// exercised across processes — the gateway's stamp and an `answer` child racing on one record.
const TSX = fileURLToPath(new URL("../node_modules/.bin/tsx", import.meta.url));
const STATE_MODULE = new URL("./state.ts", import.meta.url).href;

test("concurrent stamps and answers from separate processes both land on the record", { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-parked-contention-"));
  const parkedDir = join(dir, "parked");
  writeParkedRecord({ parkedDir }, { taskId: "708", reason: "question", sessionId: "s", branch: "agent/708", question: "?" });
  const script = join(dir, "writer.mts");
  writeFileSync(
    script,
    [
      `import { existsSync, writeFileSync } from "node:fs";`,
      `import { join } from "node:path";`,
      `import { answerParked, setParkedMessageId } from ${JSON.stringify(STATE_MODULE)};`,
      `const [role, parkedDir, dir] = process.argv.slice(2);`,
      // Hold every writer at a start barrier until all are ready, so their loops genuinely overlap.
      `writeFileSync(join(dir, "ready." + process.pid), "");`,
      `while (!existsSync(join(dir, "go"))) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);`,
      `for (let i = 0; i < 100; i++) {`,
      `  if (role === "stamp") setParkedMessageId(parkedDir, "708", 4242);`,
      `  else if (!answerParked({ parkedDir } as never, "708", "use A")) throw new Error("answer found no record");`,
      `}`,
    ].join("\n"),
  );
  const roles = ["stamp", "answer", "stamp", "answer", "stamp", "answer"];
  const children = roles.map((role) => spawn(TSX, [script, role, parkedDir, dir], { stdio: ["ignore", "ignore", "inherit"] }));
  const exits = Promise.all(
    children.map(
      (child) =>
        new Promise<number | null>((resolve, reject) => {
          child.on("error", reject);
          child.on("exit", resolve);
        }),
    ),
  );
  await awaitReadyBarrier(dir, children);
  const codes = await exits;

  assert.deepEqual(codes, [0, 0, 0, 0, 0, 0], "every writer exits zero");
  const rec = JSON.parse(readFileSync(join(parkedDir, "708.json"), "utf8"));
  assert.equal(rec.tgMessageId, 4242, "the stamp survived every answer");
  assert.equal(rec.answer, "use A", "the answer survived every stamp");
});

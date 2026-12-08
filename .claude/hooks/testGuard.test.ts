// Runs the PreToolUse test guard the way Claude Code does: the hook JSON
// (code.claude.com/docs/en/hooks › PreToolUse input) on stdin, with
// CLAUDE_PROJECT_DIR set. It must always exit 0; it asks the user with a
// permissionDecision "ask" JSON on stdout, or prints nothing.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const HOOK = fileURLToPath(new URL("./testGuard.mjs", import.meta.url));

const EXISTING = [
  'import { expect, it } from "vitest";',
  "",
  'it("adds", () => {',
  "  expect(1 + 1).toBe(2);",
  "  expect(2 + 2).toBe(4);",
  "});",
  "",
].join("\n");

// root: the fake project, holding one existing test file. other: outside it.
const dirs = { root: "", other: "" };

beforeAll(() => {
  dirs.root = mkdtempSync(path.join(tmpdir(), "test-guard-"));
  dirs.other = mkdtempSync(path.join(tmpdir(), "test-guard-other-"));
  mkdirSync(path.join(dirs.root, "src"));
  writeFileSync(path.join(dirs.root, "src/add.test.ts"), EXISTING);
});

afterAll(() => {
  for (const dir of Object.values(dirs)) {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

type Row = {
  label: string;
  tool: "Edit" | "Write";
  file: string; // relative to root, or absolute
  input: Record<string, unknown>;
};

const edit = (
  label: string,
  old: string,
  next: string,
  file = "src/add.test.ts",
): Row => ({
  label,
  tool: "Edit",
  file,
  input: { old_string: old, new_string: next, replace_all: false },
});

const write = (
  label: string,
  content: string,
  file = "src/add.test.ts",
): Row => ({
  label,
  tool: "Write",
  file,
  input: { content },
});

function runHook(stdin: string) {
  const result = spawnSync(process.execPath, [HOOK], {
    input: stdin,
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: dirs.root },
    timeout: 10_000,
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

function run(row: Row) {
  const file = path.isAbsolute(row.file)
    ? row.file
    : path.join(dirs.root, row.file);
  return runHook(
    JSON.stringify({
      session_id: "test-guard-test",
      transcript_path: "/tmp/test-guard-test.jsonl",
      cwd: dirs.root,
      permission_mode: "default",
      hook_event_name: "PreToolUse",
      tool_name: row.tool,
      tool_input: { file_path: file, ...row.input },
      tool_use_id: "toolu_test_guard_test",
    }),
  );
}

const ASK: Row[] = [
  edit(
    "Playwright test → test.fixme",
    'test("x", f)',
    'test.fixme("x", f)',
    "e2e/x.spec.ts",
  ),
  edit(
    "Playwright test → test.fail",
    'test("x", f)',
    'test.fail("x", f)',
    "e2e/x.spec.ts",
  ),
  edit(
    "test.describe → test.describe.fixme",
    'test.describe("x", f)',
    'test.describe.fixme("x", f)',
    "e2e/x.spec.ts",
  ),
  edit("it → it.runIf(false)", 'it("a", f)', 'it.runIf(false)("a", f)'),
  edit(
    "ctx.skip() inside a test",
    'it("a", (ctx) => {',
    'it("a", (ctx) => {\n  ctx.skip();',
  ),
  edit(
    "testInfo.skip() inside a test",
    'test("a", async ({}, testInfo) => {',
    'test("a", async ({}, testInfo) => {\n  testInfo.skip();',
    "e2e/x.spec.ts",
  ),
  edit("it.skip → it.only", 'it.skip("a", f)', 'it.only("a", f)'),
  edit("it → it.skip", 'it("adds", () => {', 'it.skip("adds", () => {'),
  edit("it → it.only", 'it("adds", () => {', 'it.only("adds", () => {'),
  edit("it → it.todo", 'it("adds", () => {', 'it.todo("adds");'),
  edit(
    "describe → describe.skipIf",
    'describe("x", () => {',
    'describe.skipIf(true)("x", () => {',
  ),
  edit(
    "test.concurrent → test.concurrent.skip",
    'test.concurrent("x", f)',
    'test.concurrent.skip("x", f)',
  ),
  edit("it → xit", 'it("adds", () => {', 'xit("adds", () => {'),
  edit("it → it.fails", 'it("adds", () => {', 'it.fails("adds", () => {'),
  edit(
    "expect 2 → 1",
    "  expect(1 + 1).toBe(2);\n  expect(2 + 2).toBe(4);",
    "  expect(1 + 1).toBe(2);",
  ),
  edit("expect.soft removed", "  expect.soft(a).toBe(1);\n", ""),
  edit(
    "test case removed",
    'it("a", () => {});\nit("b", () => {});',
    'it("a", () => {});',
  ),
  edit(
    "spec file in e2e",
    'test("x", f)',
    'test.skip("x", f)',
    "e2e/x.spec.ts",
  ),
  write(
    "Write overwrite drops an expect",
    EXISTING.replace("  expect(2 + 2).toBe(4);\n", ""),
  ),
  write("Write overwrite drops the case", 'import { expect } from "vitest";\n'),
  write(
    "Write new file with .only",
    'it.only("x", () => {});\n',
    "src/new.test.ts",
  ),
];

const ALLOW: Row[] = [
  edit(
    "expect added",
    "  expect(1 + 1).toBe(2);",
    "  expect(1 + 1).toBe(2);\n  expect(1).toBe(1);",
  ),
  edit(
    "expect changed in place",
    "expect(1 + 1).toBe(2)",
    "expect(1 + 1).toEqual(2)",
  ),
  edit("skip removed", 'it.skip("adds", () => {', 'it("adds", () => {'),
  edit(
    "test case added",
    'it("a", () => {});',
    'it("a", () => {});\nit("b", () => {});',
  ),
  edit(
    "not a test file",
    'it("adds", () => {',
    'it.skip("adds", () => {',
    "src/add.ts",
  ),
  edit(
    ".test.tsx is not matched",
    'it("a", f)',
    'it.skip("a", f)',
    "src/a.test.tsx",
  ),
  edit("split( is not a test case", "a.split(',')", "a"),
  edit(
    "regex .test( is not a test case",
    "  expect(/x/.test(s)).toBe(true);\n  expect(1).toBe(1);",
    "  expect(1).toBe(1);\n  expect(1).toBe(1);",
  ),
  edit(
    "test.describe.configure is not a test case",
    'test.describe.configure({ mode: "serial" });\n',
    "",
    "e2e/x.spec.ts",
  ),
  edit(
    "test.step is not a test case",
    'await test.step("a", f);\n',
    "",
    "e2e/x.spec.ts",
  ),
  write(
    "Write new test file",
    'it("x", () => {\n  expect(1).toBe(1);\n});\n',
    "src/new.test.ts",
  ),
  write("Write same content", EXISTING),
];

describe("test guard asks the user", () => {
  it.each(ASK.map((row) => [row.label, row] as const))("%s", (_, row) => {
    const { status, stdout, stderr } = run(row);
    expect(status).toBe(0);
    expect(stderr).toBe("");
    const out = JSON.parse(stdout).hookSpecificOutput;
    expect(out.hookEventName).toBe("PreToolUse");
    expect(out.permissionDecision).toBe("ask");
    expect(out.permissionDecisionReason).toContain(row.file);
  });

  it("names what it found, with before → after counts", () => {
    const { stdout } = run(ASK.find((row) => row.label === "expect 2 → 1")!);
    expect(
      JSON.parse(stdout).hookSpecificOutput.permissionDecisionReason,
    ).toContain("expect calls 2→1");
  });
});

describe("test guard stays silent: exit 0, no output", () => {
  it.each(ALLOW.map((row) => [row.label, row] as const))("%s", (_, row) => {
    const { status, stdout, stderr } = run(row);
    expect({ status, stdout, stderr }).toEqual({
      status: 0,
      stdout: "",
      stderr: "",
    });
  });

  it("ignores a test file outside the project", () => {
    const row = edit("outside", 'it("a", f)', 'it.skip("a", f)');
    row.file = path.join(dirs.other, "a.test.ts");
    expect(run(row)).toEqual({ status: 0, stdout: "", stderr: "" });
  });

  it("ignores a sibling folder whose name starts with the root's", () => {
    const row = edit("sibling", 'it("a", f)', 'it.skip("a", f)');
    row.file = `${dirs.root}-other/a.test.ts`;
    expect(run(row)).toEqual({ status: 0, stdout: "", stderr: "" });
  });
});

describe("test guard fails open", () => {
  it("exits 0 with no output when its input is not JSON", () => {
    expect(runHook("not json")).toEqual({ status: 0, stdout: "", stderr: "" });
  });

  it("exits 0 with no output without CLAUDE_PROJECT_DIR", () => {
    const result = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({
        tool_name: "Edit",
        tool_input: {
          file_path: path.join(dirs.root, "src/add.test.ts"),
          old_string: "it(",
          new_string: "it.skip(",
        },
      }),
      encoding: "utf8",
      env: { ...process.env, CLAUDE_PROJECT_DIR: "" },
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
  });
});

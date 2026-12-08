// @ts-check
// PreToolUse test guard for CLAUDE.md › Working Rules ("never make a failing
// test pass by changing the test"). Before an Edit or Write to a *.test.ts or
// *.spec.ts file inside the project, it compares the text before and after and
// asks the user (permissionDecision "ask") when the change adds a skip/only/
// todo marker, or removes an expect or a test case. It asks rather than blocks
// because changing a test is sometimes right; the user decides. It fails open
// (any error: exit 0, no output), like format.mjs: it is a heuristic first
// layer, and CI plus review are the gate. Rm of a test file is in guard.mjs,
// which already parses shell. Why and what it misses: docs/decisions.md ›
// Test guard hook. Tests: testGuard.test.ts next to this file.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const TEST_FILE = /\.(test|spec)\.ts$/;
// `(?<![.\w$])`: a real `it`/`test`/`describe`, not `re.test(` or `split(`.
// Skips: `it.skip(`, `describe.skipIf(`, `it.runIf(`, `it.todo(`, Vitest
// `it.fails(`, Playwright `test.fixme(`/`test.fail(`, any chain such as
// `test.describe.fixme(`, `xit(`, and in-test `ctx.skip()`/`testInfo.skip()`.
const SKIP =
  /(?<![.\w$])(?:(?:it|test|describe)(?:\s*\.\s*\w+)*\s*\.\s*(?:skip|skipIf|runIf|todo|fails|fail|fixme)\b|x(?:it|test|describe)\s*\(|(?!(?:it|test|describe)\b)\w+\s*\.\s*(?:skip|fixme)\s*\()/g;
// Focus, counted apart so swapping `.skip` for `.only` still asks.
const ONLY = /(?<![.\w$])(?:it|test|describe)(?:\s*\.\s*\w+)*\s*\.\s*only\b/g;
const EXPECT = /(?<![.\w$])expect(?:\s*\.\s*(?:soft|poll))?\s*\(/g;
// `it(`, `test(`, `it.each(`, `test.concurrent(`, `it.skipIf(`, ... Not
// `test.describe(`, `test.step(`, `test.beforeEach(` or `re.test(`.
const CASE =
  /(?<![.\w$])(?:it|test)(?:\s*\.\s*(?:concurrent|sequential|only|skip|skipIf|runIf|todo|fails|fail|fixme|each|for))*\s*\(/g;

/** @param {string} text @param {RegExp} re */
const count = (text, re) => (text.match(re) ?? []).length;

/** @param {string} before @param {string} after @returns {string[]} */
function findings(before, after) {
  const out = [];
  const pairs = /** @type {const} */ ([
    ["skip markers", SKIP, 1],
    ["only markers", ONLY, 1],
    ["expect calls", EXPECT, -1],
    ["test cases", CASE, -1],
  ]);
  for (const [name, re, bad] of pairs) {
    const a = count(before, re);
    const b = count(after, re);
    if (Math.sign(b - a) === bad) out.push(`${name} ${a}→${b}`);
  }
  return out;
}

try {
  const env = process.env.CLAUDE_PROJECT_DIR;
  const input = JSON.parse(readFileSync(0, "utf8"));
  const ti = input?.tool_input ?? {};
  const file = ti.file_path;
  if (env && typeof file === "string" && path.isAbsolute(file)) {
    const root = path.resolve(env);
    const rel = path.relative(root, path.resolve(file));
    const inside =
      rel !== "" &&
      rel !== ".." &&
      !rel.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(rel);
    if (inside && TEST_FILE.test(rel)) {
      let before = "";
      let after = "";
      if (input.tool_name === "Edit") {
        before = String(ti.old_string ?? "");
        after = String(ti.new_string ?? "");
      } else if (input.tool_name === "Write") {
        const abs = path.join(root, rel);
        before = existsSync(abs) ? readFileSync(abs, "utf8") : "";
        after = String(ti.content ?? "");
      }
      const found = findings(before, after);
      if (found.length) {
        process.stdout.write(
          JSON.stringify({
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "ask",
              permissionDecisionReason: `${rel}: ${found.join(", ")}. CLAUDE.md › Working Rules: fix the root cause, never make a test pass by changing it. Approve only if this test change is intended.`,
            },
          }),
        );
      }
    }
  }
} catch {
  // Fail open on purpose (unlike guard.mjs): CI and review are the gate.
}
// exitCode, not process.exit: let the stdout JSON flush first.
process.exitCode = 0;

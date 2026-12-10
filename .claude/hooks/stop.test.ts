// Runs the Stop hook the way Claude Code does: the hook JSON
// (code.claude.com/docs/en/hooks › Stop input) on stdin, with
// CLAUDE_PROJECT_DIR set. Each case builds a tiny fake project (a git repo with
// stub typecheck/lint/test scripts), so no real check runs.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const HOOK = fileURLToPath(new URL("./stop.mjs", import.meta.url));
const OK = "node -e 0";
const FAIL = (msg: string) =>
  `node -e "console.error('${msg}');process.exit(1)"`;

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true });
});

/** A git repo with the given scripts and untracked files (paths relative). */
function project(
  scripts: Partial<Record<"typecheck" | "lint" | "test", string>>,
  files: string[],
) {
  const root = mkdtempSync(path.join(tmpdir(), "stop-hook-"));
  made.push(root);
  const all = { typecheck: OK, lint: OK, test: OK, ...scripts };
  writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ scripts: all }),
  );
  // Commit package.json so it is not itself an "uncommitted change"; only the
  // files a case lists should count.
  spawnSync("git", ["init", "-q"], { cwd: root });
  spawnSync("git", ["add", "package.json"], { cwd: root });
  spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init"],
    { cwd: root },
  );
  for (const file of files) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), "x\n");
  }
  return root;
}

function run(root: string | undefined, input: unknown = {}) {
  const env = { ...process.env };
  delete env.CLAUDE_PROJECT_DIR;
  if (root) env.CLAUDE_PROJECT_DIR = root;
  const result = spawnSync(process.execPath, [HOOK], {
    input: typeof input === "string" ? input : JSON.stringify(input),
    encoding: "utf8",
    env,
  });
  return { code: result.status, out: result.stdout };
}

describe("stop hook", () => {
  it("passes silently when every check passes", () => {
    const { code, out } = run(project({}, ["src/a.ts"]));
    expect(code).toBe(0);
    expect(out).toBe("");
  });

  it("blocks with the failing check's output", () => {
    const root = project({ test: FAIL("3 tests failed") }, ["src/a.ts"]);
    const { code, out } = run(root);
    expect(code).toBe(0);
    const json = JSON.parse(out);
    expect(json.decision).toBe("block");
    expect(json.reason).toContain("npm run test failed");
    expect(json.reason).toContain("3 tests failed");
    expect(json.reason).not.toContain("npm run lint failed");
  });

  it("reports every failing check, not only the first", () => {
    const root = project(
      { typecheck: FAIL("type error"), lint: FAIL("lint error") },
      ["src/a.ts"],
    );
    const json = JSON.parse(run(root).out);
    expect(json.reason).toContain("npm run typecheck failed");
    expect(json.reason).toContain("npm run lint failed");
  });

  it("does not block again when stop_hook_active is true", () => {
    const root = project({ test: FAIL("still red") }, ["src/a.ts"]);
    const { code, out } = run(root, { stop_hook_active: true });
    expect(code).toBe(0);
    expect(out).toBe("");
  });

  it.each([
    ["no changes at all", []],
    ["a docs-only change", ["docs/notes.md", "README.md"]],
    ["a Claude outputs change", ["Claude outputs/guide.md"]],
  ])("skips the checks for %s", (_name, files) => {
    const root = project({ test: FAIL("would fail") }, files);
    expect(run(root).out).toBe("");
  });

  it.each([
    "src/lib/money.ts",
    "e2e/home.spec.ts",
    "prisma/schema.prisma",
    ".claude/hooks/stop.mjs",
    "package-lock.json",
    "tsconfig.json",
    "eslint.config.mjs",
  ])("runs the checks when %s changed", (file) => {
    const root = project({ test: FAIL("red") }, [file]);
    expect(JSON.parse(run(root).out).decision).toBe("block");
  });

  it("fails open on bad input", () => {
    const root = project({ test: FAIL("red") }, ["src/a.ts"]);
    expect(run(root, "not json")).toEqual({ code: 0, out: "" });
    expect(run(root, "")).toEqual({ code: 0, out: "" });
  });

  it("fails open without CLAUDE_PROJECT_DIR or outside a git repo", () => {
    expect(run(undefined)).toEqual({ code: 0, out: "" });
    const bare = mkdtempSync(path.join(tmpdir(), "stop-hook-bare-"));
    made.push(bare);
    expect(run(bare)).toEqual({ code: 0, out: "" });
  });
});

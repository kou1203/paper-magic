#!/usr/bin/env node
// PreToolUse hook (Bash): runs `npm run lint` before Claude runs `git commit`,
// and blocks the commit (exit 2) when lint fails.
//
// The commit often happens in a worktree (`cd ../paper-magic-worktrees/X && git commit`
// or `git -C <dir> commit`), so lint runs in the directory the commit targets,
// not in the session's working directory.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const MAX_OUTPUT_CHARS = 4000;

function readInput() {
  try {
    return JSON.parse(readFileSync(0, "utf8"));
  } catch {
    return null;
  }
}

function unquote(word) {
  const s = word.replace(/^(["'])(.*)\1$/, "$2");
  return s === "~" || s.startsWith("~/") ? join(homedir(), s.slice(1)) : s;
}

const WORD = String.raw`("[^"]*"|'[^']*'|[^\s;&|]+)`;
// `git [global options] commit`, capturing a `-C <dir>` if present.
const GIT_COMMIT = new RegExp(
  String.raw`(?:^|[\s;&|(])git((?:\s+(?:-C\s+${WORD}|-c\s+\S+|--[\w-]+(?:=\S+)?))*)\s+commit\b`,
  "d",
);

/**
 * The command with heredoc bodies and the inside of quoted strings replaced by
 * "_" (same length, so indices still line up with the original). Text such as
 * `echo "git commit"` or a commit message mentioning it is then not a commit.
 */
function maskLiterals(command) {
  const masked = command.replace(
    /(<<-?\s*(['"]?)(\w+)\2[^\n]*\n)([\s\S]*?)(\n[ \t]*\3(?=\n|$))/g,
    (_, head, _q, _tag, body, tail) => head + body.replace(/[^\n]/g, "_") + tail,
  );
  let out = "";
  let quote = null;
  for (let i = 0; i < masked.length; i++) {
    const ch = masked[i];
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < masked.length) {
        out += "__";
        i++;
      } else if (ch === quote) {
        quote = null;
        out += ch;
      } else {
        out += "_";
      }
    } else {
      if (ch === '"' || ch === "'") quote = ch;
      out += ch;
    }
  }
  return out;
}

/** Directory the commit runs in, or null when the command is not a commit. */
function commitDirectory(command, cwd) {
  const match = GIT_COMMIT.exec(maskLiterals(command));
  if (!match) return null;

  // Follow `cd` steps that come before the commit.
  let dir = cwd;
  const before = command.slice(0, match.index + 1);
  for (const cd of before.matchAll(new RegExp(String.raw`(?:^|[\s;&|(])cd\s+${WORD}`, "g"))) {
    dir = resolve(dir, unquote(cd[1]));
  }
  // Matched on the masked text; read the options back from the original so quoted paths survive.
  const options = match.indices[1] ? command.slice(...match.indices[1]) : "";
  const dashC = new RegExp(String.raw`-C\s+${WORD}`).exec(options);
  if (dashC) dir = resolve(dir, unquote(dashC[1]));
  return dir;
}

/** Nearest directory at or above `dir` whose package.json has a lint script. */
function lintRoot(dir) {
  for (let current = dir; ; current = dirname(current)) {
    const pkg = join(current, "package.json");
    if (existsSync(pkg)) {
      try {
        if (JSON.parse(readFileSync(pkg, "utf8")).scripts?.lint) return current;
      } catch {
        // Unreadable package.json: keep looking upward.
      }
    }
    if (dirname(current) === current) return null;
  }
}

const input = readInput();
const command = input?.tool_input?.command;
if (typeof command !== "string") process.exit(0);

const dir = commitDirectory(command, input.cwd || process.cwd());
if (!dir) process.exit(0);
const root = lintRoot(dir);
if (!root) process.exit(0);

if (!existsSync(join(root, "node_modules"))) {
  process.stderr.write(
    `コミットを中止しました。${root} に node_modules が無いため lint を実行できません。\n` +
      `そのディレクトリで npm install を実行してから、もう一度コミットしてください。\n`,
  );
  process.exit(2);
}

const result = spawnSync("npm", ["run", "lint", "--silent"], { cwd: root, encoding: "utf8", timeout: 170_000 });
if (result.status === 0) process.exit(0);

const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
const shown = output.length > MAX_OUTPUT_CHARS ? `${output.slice(0, MAX_OUTPUT_CHARS)}\n…(省略)` : output;
const reason = result.error ? `lint を実行できませんでした: ${result.error.message}` : "lint でエラーが見つかりました。";
process.stderr.write(
  `コミットを中止しました。${reason}\n実行場所: ${root}\n修正してから、もう一度コミットしてください。\n\n${shown}\n`,
);
process.exit(2);

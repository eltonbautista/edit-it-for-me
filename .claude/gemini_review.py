"""Has Gemini review the work on this branch, through Antigravity's `agy`, and prints its report.

    python3 .claude/gemini_review.py [BASE] [--anyway]

BASE is the branch or commit the work started from (main when left out). With little of the week's allowance left it
does not start, unless told to with --anyway: the allowance is also for everything else done with Antigravity.

It asks what the Orca quick command "Fresh review (Gemini)" asks. Gemini gets a throwaway copy of what git tracks
(uncommitted changes too, but `git add` new files first), without the history, and can only read it: no commands, no
writing, no web pages, nothing from the home folder. What it reads there goes to Google.
"""
import io
import json
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

CHANGES = "_changes"
MOST = 700_000   # bytes of changes in the prompt: a command can have about a million in all
LEAST = 25       # percent of the week's allowance: a change of 130 lines took 22, one of 10,000 lines 42

PROMPT = f"""Review the changes on this branch as someone who has never seen them.

1. Read AGENTS.md, and the spec if there is one. Compare this branch with the branch it started from (usually main), including changes that are not committed yet.
2. Report only problems that change what the software does: bugs, security holes, lost data, broken accessibility, or a requirement from the spec that is missing.
3. For each problem, give the file and line, the exact steps to trigger it, how sure you are, and the smallest fix. Put the worst first.
4. Skip style and naming. If you find nothing, say so. Finish with what you could not check.

This is a report only. Do not edit, create or delete files. Do not commit, push or install anything. Run one heavy check at a time.

You are in a throwaway copy of the branch, made for this review. Commands are switched off, so read files instead. The
change to the code is at the end of this message, with the whole function around each change: go through all of it before
you report. {CHANGES}/<path>.diff has the change to each file, tests and documentation too, {CHANGES}/files.txt lists them,
and the files themselves are in place as they are now. Open those you need to be sure, several at a time and not one by
one. The rules AGENTS.md points to are in CLAUDE.md, the specs in docs/superpowers/specs. In the report, use the files'
own paths."""

SETTINGS = {
    "agentMode": "",
    "toolPermission": "request-review",
    "allowNonWorkspaceAccess": False,
    "enableTerminalSandbox": True,
    "useG1Credits": False,
    # Without a rule it would have to ask, and with nobody there to answer the run ends without a report.
    "permissions": {"deny": ["command(*)", "write_file(*)", "read_url(*)", "execute_url(*)", "mcp(*)",
                             f"read_file({Path.home()})"]},
}


def git(*arguments):
    return subprocess.run(["git", *arguments], check=True, stdout=subprocess.PIPE).stdout


def is_code(name):
    return not (name.endswith(".md") or "/tests/" in name or ".test." in name)


def lay_out(base, work, folder):
    """
    Puts the files as they are now in `folder`, and what changed in its `_changes`. Returns the changed files, and the
    change to the code: with that in the prompt it has far less to open, and all it has read is sent again each time.
    """
    with tarfile.open(fileobj=io.BytesIO(git("archive", "--format=tar", work))) as files:
        files.extractall(folder)
    compare = ["diff", "--no-ext-diff", "--no-renames"]
    changed = git(*compare, "--name-only", "-z", base, work).decode().split("\0")[:-1]
    for name in changed:
        place = folder / CHANGES / f"{name}.diff"
        place.parent.mkdir(parents=True, exist_ok=True)
        place.write_bytes(git(*compare, base, work, "--", name))
    if changed:
        (folder / CHANGES / "files.txt").write_bytes(git(*compare, "--stat=200", base, work))
    code = [name for name in changed if is_code(name)]
    for around in (["--function-context"], []):
        diff = git(*compare, *around, base, work, "--", *code) if code else b""
        if len(diff) <= MOST:
            return changed, diff.decode("utf-8", "replace").replace("\0", "")
    return changed, f"(It is too long to show here: read it in {CHANGES}.)"


def allowance():
    """How many percent of the week's allowance are left ("?" when `agy` won't say), and the day it is full again."""
    said = subprocess.run(["agy", "usage"], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, text=True).stdout
    left = re.search(r"(\d+)(?:\.\d+)?%(?:\s+(\d{4}-\d\d-\d\d))?", said)
    return (int(left.group(1)), left.group(2) or "") if left else ("?", "")


def ask(folder, diff):
    """Runs the review in `folder`. Returns its outcome, the model, and how often it opened a file."""
    awake = ["caffeinate", "-i"] if shutil.which("caffeinate") else []   # a Mac that goes to sleep breaks it off
    run = subprocess.Popen(
        [*awake, "agy", "-p", f"{PROMPT}\n\n{diff}", "--effort", "high", "--settings", json.dumps(SETTINGS),
         "--sandbox", "--output-format", "stream-json", "--print-timeout", "45m"],
        cwd=folder, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, text=True)
    outcome, model, opened = {}, "Gemini", 0
    for line in run.stdout:
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if not isinstance(event, dict):
            continue
        model = (event.get("init") or {}).get("model") or model
        outcome = event.get("result") or outcome
        step = event.get("step_update") or {}
        opened += step.get("tool_name") == "read_file" and step.get("state") == "DONE"
    run.wait()
    return outcome, model, opened


def main():
    came_from = next((word for word in sys.argv[1:] if not word.startswith("--")), "main")
    base = git("merge-base", came_from, "HEAD").decode().strip()
    work = git("stash", "create").decode().strip() or "HEAD"
    with tempfile.TemporaryDirectory(prefix="gemini-review-", dir="/tmp") as place:   # never in the home folder
        folder = Path(place).resolve()
        changed, diff = lay_out(base, work, folder)
        if not changed:
            print(f"Nothing has changed since {came_from}.")
            return 0
        try:
            before, full_again = allowance()
        except FileNotFoundError:
            print("No review: Antigravity's command-line tool (agy) is not installed.", file=sys.stderr)
            return 1
        if before != "?" and before < LEAST and "--anyway" not in sys.argv:
            print(f"No review: {before}% of the week's Gemini allowance is left, and a review takes 20 to 40%. "
                  f"It is full again on {full_again or 'another day'}. --anyway starts it all the same.", file=sys.stderr)
            return 1
        outcome, model, opened = ask(folder, diff)
    if not outcome.get("response"):
        # It can end like this with "SUCCESS" and exit code 0.
        print(f"No review: Gemini gave no report ({json.dumps(outcome) if outcome else 'no answer'}).", file=sys.stderr)
        return 1
    used = outcome.get("usage") or {}
    print(outcome["response"])
    print(f"\n---\n{model}, {(outcome.get('duration_seconds') or 0) / 60:.1f} minutes, {len(changed)} changed files, "
          f"{opened} times a file opened, {used.get('input_tokens') or 0:,} new tokens read, "
          f"{used.get('output_tokens') or 0:,} written. Weekly allowance left: {before}% before, {allowance()[0]}% after.")
    return 0


if __name__ == "__main__":
    sys.exit(main())

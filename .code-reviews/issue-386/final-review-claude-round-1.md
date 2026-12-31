Action: 70a005d7-b9cf-4d5d-9f78-4c5be7613461
Round: 1
Input set hash: 4f8eef56b71dc263dd4e78cfe5c56908590b7c034f5af06ad513e528429092ac
Reviewed commit: b4f9d9c1b791881291da59739ef5c008182c21ac

## Findings

### equals-agents-as-path
Severity: minor
Location: src/cli.ts:1888
Rule: A mistyped option in the two-argument form should be refused before any SSH connection, as `--agents` without a value and unknown options already are.
Failure: The three-token shortcut excludes only the exact tokens `--agents` and `--product`. `coord remote aws 42 --agents=codex` therefore skips `parseArgs` and the saved remotes, and opens SSH to a host literally named `aws` with `--agents=codex` as the repository path. In a check with a fake `ssh`, the request decoded to `{"key":"42","product":"--agents=codex"}`. The user gets a connection or missing-repository error instead of an option error. No work starts with the wrong roster, and the baseline already accepted any third token as a path, so this does not block. Also excluding tokens that start with `--agents=` or `--product=` would fix it while keeping paths such as `--archive` working.

## Verdict

Outcome: no blockers
The change meets the issue and the approved plan. The agent list travels as a second encoded word, reaches the server's existing `--agents` handling, and is refused by an older server instead of ignored. Saved remotes resolve from the workspace config, keep absolute paths unchanged, survive a reinstall, and give the required error for an unknown name. The three-argument form is unchanged. I read the full diff and the surrounding code, typechecked a scratch copy of the source, and ran ten argument combinations through `coord remote` with a fake `ssh`. I did not run the test files, and no recorded test results were supplied.

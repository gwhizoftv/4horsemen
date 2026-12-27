# Plan review — issue 337

Bound plans:

- grok `b4b06b6fc02fcc30ffd231692c1d42ad3be701fb` at `.plans/issue-337/plan.md`
- codex `755564bbe00f18ba69f24ddb623fad3731226e90` at `.plans/issue-337/plan.md`
- antigravity `8bc31f8758019c9285b773dbece6b30564935857` at `.plans/issue-337/plan.md`

## Findings

### Grok `b4b06b6fc02fcc30ffd231692c1d42ad3be701fb`

1. Plan claim: Reuse and Scope stores `productInstall` as `{ argv, directory }`, runs the saved command in each agent clone, and prepends `{ name: "install", argv }` to inferred final checks. The rule that must hold: when the project is in a subfolder, the owner enters a command and the folder; that install runs in each clone; the same command is the first final check so a fresh worktree can run the others. If the plan is followed as written, an owner who approves `pnpm install --frozen-lockfile` in `packages/app` gets a clone install and a generated final check that run at the repository root, so the nested lockfile is never installed and later checks still lack dependencies. Smallest correction: execute the saved command in the saved directory in each clone and in the generated first final check.

2. Plan claim: the Tests section covers detection, approval, re-onboard skip, start refresh, failure reporting, and tracked-file preservation. The rule that must hold: proposed tests must fail before the change and pass after it for the required folder path. If the plan is followed as written, a nested-project approval can ship without a test that the clone install and final check use the saved folder. Smallest correction: add one onboard or verification case that declares a subfolder command and asserts the stub runs in that folder.

The grok plan otherwise stays inside the issue, reuses existing onboarding, schema, start, and Node-pin helpers, justifies `src/productInstall.ts`, and keeps tests in the existing fast and system files.

### Codex `755564bbe00f18ba69f24ddb623fad3731226e90`

1. Plan claim: Exact File List and Reuse and Scope add optional `installCwd` on generated install commands and carry that extension through `CheckCommand`, workspace checks, `startStateSchema`, and `checkAmendmentSchema`, while the changed-file list names `src/state.ts` and omits `src/protocol.ts`. The rule that must hold: `coordinatorConfigSchema.checks`, `startStateSchema.checks`, and `checkAmendmentSchema.commands` are arrays of `checkCommandSchema`, and `checkCommandSchema` in `src/protocol.ts` is a strict object, so an unknown key fails parse. If the plan is followed as written, onboard can save a generated install check with `installCwd`, then `readConfig` or start-state initialization rejects that document and start fails after clone wiring. Smallest correction: add the optional field to `checkCommandSchema` in `src/protocol.ts` and list that file, or keep final checks as name plus argv and apply the saved install folder only when executing that install.

The codex plan otherwise stays close to the issue, reuses discovery, prompts, path confinement, and verification helpers, justifies `src/dependencyInstall.ts`, and proposes focused tests. The `installCwd` parse failure is blocking.

### Antigravity `8bc31f8758019c9285b773dbece6b30564935857`

1. Plan claim: Exact file list to be created, `detectDependencyInstall`, falls back to a `yarn --version` probe when Yarn files are inconclusive. The rule that must hold: project-command discovery is file-only, and package-manager execution that can run install scripts happens only after saved, declared, or interactive approval. If the plan is followed as written, onboarding a Yarn repository whose files do not identify Classic versus Berry runs `yarn --version` before approval, so detection executes the package manager and can trigger Corepack. Smallest correction: decide the Yarn command from `packageManager`, `.yarnrc.yml`, and the lockfile header only; if still unknown, offer manual entry or none.

2. Plan claim: Exact File List adds optional `cwd` to `checkCommandSchema` and changes `src/hookPolicy.ts`, `src/doctor.ts`, `src/verificationReceipts.ts`, and `src/verificationRunner.ts` so verify commands, doctor lookup, and receipt keys honor `cwd`. The rule that must hold: keep the smallest change that fully solves the issue and preserve the existing hook and verification lifecycles unless the issue requires a change. If the plan is followed as written, a declared local verify command with `cwd` takes a new hook execution path, and receipt identity changes for cwd-bearing commands, even though the issue only requires the approved install to run in the chosen folder in clones and as the first final check. Smallest correction: store the folder on the saved install decision and apply it when running clone installs and the generated final install check, leaving ordinary verify commands on the current clone or worktree root.

The antigravity plan covers the acceptance criteria and reuses existing fixtures, and `src/dependencies.ts` is a justified new file. The Yarn probe and the global check `cwd` expansion put it outside the smallest in-issue change. Its tests also backtick `vitest.config.ts` and `vitest.system.config.ts`, which would enter the approved map even though those files are not meant to change.

## Conclusion

None of the three bound plans is ready to implement unchanged.

Grok `b4b06b6fc02fcc30ffd231692c1d42ad3be701fb` must run the saved install in the saved folder for both clone installs and the generated first final check, and it must test that folder path.

Codex `755564bbe00f18ba69f24ddb623fad3731226e90` must make generated `installCwd` survive the strict `checkCommandSchema` used by config, start state, and amendments, or keep that folder off the check object.

Antigravity `8bc31f8758019c9285b773dbece6b30564935857` must keep Yarn detection file-only and confine folder handling to the approved install rather than adding `cwd` to every check, hook, doctor lookup, and receipt key.

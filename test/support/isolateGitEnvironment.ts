import { hermeticGitEnv } from "../../src/mirror.js";

// Additional repository-local variables from git rev-parse --local-env-vars.
const extraLocalKeys = [
  "GIT_SHALLOW_FILE",
  "GIT_GRAFT_FILE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_REPLACE_REF_BASE"
];

// A path-limited commit exports an absolute index path that overrides the fixture's cwd.
const hermetic = hermeticGitEnv();
for (const key of Object.keys(process.env)) {
  if (!(key in hermetic) || extraLocalKeys.includes(key)) delete process.env[key];
}

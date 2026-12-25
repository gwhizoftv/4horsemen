import { hermeticGitEnv } from "../../src/mirror.js";

/** Repository-local names from git rev-parse --local-env-vars that hermeticGitEnv keeps. */
const historyRedirectors = ["GIT_SHALLOW_FILE", "GIT_GRAFT_FILE", "GIT_IMPLICIT_WORK_TREE", "GIT_NO_REPLACE_OBJECTS", "GIT_REPLACE_REF_BASE"];

// Hooks export the committing repository's Git variables; no fixture may inherit them.
const hermetic = hermeticGitEnv();
for (const key of Object.keys(process.env)) {
  if (!(key in hermetic) || historyRedirectors.includes(key)) delete process.env[key];
}

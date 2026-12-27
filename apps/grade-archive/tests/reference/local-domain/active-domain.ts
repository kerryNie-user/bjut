import { readFileSync } from "node:fs";
import { join } from "node:path";

import { userDataDirectory } from "../platform/paths.js";
import { normalizeLocalDomain } from "./domain.js";

function defaultDomainPath(): string {
  if (process.platform === "win32") return join(userDataDirectory("GradeArchive"), "domain");
  return "/Library/Application Support/BJUTApp/domain";
}

export function readActiveLocalDomain(path = defaultDomainPath()): string {
  try {
    return normalizeLocalDomain(readFileSync(path, "utf8"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return "bjut.com";
    throw error;
  }
}

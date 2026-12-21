import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  executeAtomQuery,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId, ProjectWriteFileError } from "@t3tools/contracts";
import { Schema } from "effect";
import { msg, type M } from "gt-react";

import { withDecodedBom } from "~/lib/addProjectToMachine";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { projectEnvironment } from "~/state/projects";

import { copyPaths, projectRelativePath } from "./canvasCopies";

export type DuplicateResult =
  | { readonly _tag: "copied"; readonly path: string }
  | { readonly _tag: "failed"; readonly reason: string };

function failureMessage(result: Parameters<typeof squashAtomCommandFailure>[0], m: M): string {
  return thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("An error occurred."));
}

const isProjectWriteFileError = Schema.is(ProjectWriteFileError);

/** Another file took this name between the check and the write. */
function nameTaken(result: Parameters<typeof squashAtomCommandFailure>[0]): boolean {
  const error = squashAtomCommandFailure(result);
  return isProjectWriteFileError(error) && error.failure === "file_exists";
}

/**
 * Copies a page's file beside it, under the first of its copy names no file has yet. Nothing
 * is overwritten: the write only creates, so a file made after the check keeps its name.
 */
export async function duplicatePageFile(input: {
  readonly m: M;
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string;
  readonly path: string;
  /** Copy paths already visible on the canvas; skipped without an extra remote read round-trip. */
  readonly knownPaths?: ReadonlySet<string>;
}): Promise<DuplicateResult> {
  const { m, environmentId, workspaceRoot: cwd, knownPaths } = input;
  const relativePath = projectRelativePath(input.path, cwd);
  if (relativePath === null) {
    return { _tag: "failed", reason: m(msg("Only files in this project can be duplicated.")) };
  }
  const read = await executeAtomQuery(
    appAtomRegistry,
    projectEnvironment.readFile({ environmentId, input: { cwd, relativePath } }),
    { label: "Read page to duplicate", reportFailure: false, refresh: true },
  );
  if (read._tag === "Failure") return { _tag: "failed", reason: failureMessage(read, m) };
  if (read.value.truncated) return { _tag: "failed", reason: m(msg("Too large to copy.")) };
  const contents = withDecodedBom(read.value);
  for (const path of copyPaths(input.path)) {
    if (knownPaths?.has(path)) continue;
    const candidate = projectRelativePath(path, cwd);
    if (candidate === null) break;
    const taken = await executeAtomQuery(
      appAtomRegistry,
      projectEnvironment.readFile({
        environmentId,
        input: { cwd, relativePath: candidate, allowMissing: true },
      }),
      { label: "Check a copy's name", reportFailure: false, refresh: true },
    );
    if (taken._tag === "Failure") return { _tag: "failed", reason: failureMessage(taken, m) };
    if (taken.value.exists !== false) continue;
    const written = await runAtomCommand(
      appAtomRegistry,
      projectEnvironment.writeFile,
      { environmentId, input: { cwd, relativePath: candidate, contents, createOnly: true } },
      { label: "Duplicate page", reportFailure: false },
    );
    if (written._tag === "Failure" && nameTaken(written)) continue;
    return written._tag === "Failure"
      ? { _tag: "failed", reason: failureMessage(written, m) }
      : { _tag: "copied", path };
  }
  return { _tag: "failed", reason: m(msg("Every name for a copy is taken.")) };
}

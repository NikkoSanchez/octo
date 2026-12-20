import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { makeSnapshot, type ChangedFile as StepFile, type FileChangeKind, type ReviewSnapshot } from "@octo/core";
import { findExecutable, ProcessFailure, runProcess } from "@octo/core/node";
import { UnifiedDiffParser } from "./diff";
import { GitService } from "./service";

/**
 * Read-only comparisons for Changes' Last turn and Branch scopes.
 *
 * A turn snapshot is a Git tree of the whole working tree (tracked and untracked, ignore rules
 * respected), written through a private copy of the index so the real index, HEAD and refs never
 * change. Its blobs land in the object database as loose objects that Git's own garbage collection
 * removes later; nothing references them.
 */
export class GitCompare {
  constructor(private readonly git = new GitService()) {}

  async snapshotTree(root: string): Promise<string> {
    const executable = findExecutable("git");
    if (!executable) throw new ProcessFailure("missing", "git");
    const folder = await mkdtemp(join(tmpdir(), "octo-snapshot-"));
    const index = join(folder, "index");
    try {
      // Starting from the real index keeps its stat cache, so unchanged files are not hashed again.
      const real = await this.git.text(["rev-parse", "--git-path", "index"], root);
      const copied = await copyFile(isAbsolute(real) ? real : join(root, real), index).then(() => true, () => false);
      const environment = { GIT_INDEX_FILE: index };
      const run = async (args: string[]) => {
        const result = await runProcess(executable, GitService.invocation(args), { directory: root, environment, timeout: 60 });
        if (result.status !== 0) throw new ProcessFailure("exited", GitService.message(result));
        return result.output.toString("utf8").trim();
      };
      if (!copied) await run(["read-tree", "--empty"]);
      // The repository's fsmonitor command is not needed to hash files and must not run here.
      await run([...GitService.listingConfiguration, "add", "--all", "--", "."]);
      return await run(["write-tree"]);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }

  /** The merge base with the default branch: origin's HEAD, else main or master. */
  async branchBase(root: string): Promise<{ base: string; name: string } | undefined> {
    const candidates: string[] = [];
    const remoteHead = await this.git.text(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], root).catch(() => "");
    if (remoteHead) candidates.push(remoteHead);
    candidates.push("origin/main", "origin/master", "main", "master");
    const current = await this.git.text(["branch", "--show-current"], root).catch(() => "");
    for (const name of candidates) {
      if (name === current) continue;
      const base = await this.git.text(["merge-base", "HEAD", name], root).catch(() => "");
      if (/^[0-9a-f]{40,64}$/.test(base)) return { base, name };
    }
    return undefined;
  }

  /** Files that differ from `from` to `to`, or to the working tree when `to` is undefined. */
  async files(root: string, from: string, to?: string): Promise<StepFile[]> {
    GitCompare.check(from, to);
    const range = to === undefined ? [from] : [from, to];
    const base = ["diff", "--no-ext-diff", "--no-textconv", "--find-renames", "-z"];
    const [status, numstat] = await Promise.all([
      this.git.git([...base, "--name-status", ...range], root),
      this.git.git([...base, "--numstat", ...range], root),
    ]);
    if (status.status !== 0) throw new ProcessFailure("exited", GitService.message(status));
    if (numstat.status !== 0) throw new ProcessFailure("exited", GitService.message(numstat));
    const counts = GitCompare.parseNumstatZ(numstat.output.toString("utf8"));
    return GitCompare.parseNameStatusZ(status.output.toString("utf8")).map((file) => ({ ...file, ...counts.get(file.path) }));
  }

  /** One diff per path, read-only, for display beside the turn or branch it belongs to. */
  async snapshots(root: string, projectID: string, from: string, to: string | undefined, files: StepFile[], lineLimit = 20_000): Promise<ReviewSnapshot[]> {
    GitCompare.check(from, to);
    const result: ReviewSnapshot[] = [];
    let total = 0;
    for (const file of files) {
      if (file.path.startsWith("/") || (file.previousPath ?? "").startsWith("/")) continue;
      if (total > lineLimit) {
        result.push(makeSnapshot({ projectID, workingDirectory: root, path: file.path, scope: "working", baseRevision: from, lines: [], notice: GitService.deferredNotice }));
        continue;
      }
      const args = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--unified=5", "--find-renames", from, ...(to ? [to] : []), "--",
        ...(file.previousPath ? [file.previousPath] : []), file.path];
      const output = await this.git.git(args, root);
      let notice: string | undefined, lines = [] as ReviewSnapshot["lines"];
      if (output.status !== 0) notice = GitService.message(output);
      else if (output.output.length > 2_000_000) notice = "Diff exceeds the 2 MB preview limit.";
      else {
        const patch = output.output.toString("utf8");
        lines = UnifiedDiffParser.parse(patch);
        if (lines.length === 0) notice = patch.includes("Binary files") ? "Binary file changed." : "No text changes (a rename or mode change).";
      }
      total += lines.length;
      result.push(makeSnapshot({ projectID, workingDirectory: root, path: file.path, scope: "working", baseRevision: from, lines, ...(notice ? { notice } : {}) }));
    }
    return result;
  }

  /** Object names only: these become argument positions, never options or paths. */
  private static check(from: string, to: string | undefined): void {
    const valid = (value: string) => /^[0-9a-f]{40,64}$/.test(value);
    if (!valid(from) || (to !== undefined && !valid(to))) throw new ProcessFailure("exited", "Invalid comparison.");
  }

  static parseNameStatusZ(output: string): StepFile[] {
    const records = output.split("\0");
    const files: StepFile[] = [];
    for (let i = 0; i < records.length; i++) {
      const code = records[i];
      if (!code) continue;
      const letter = code[0];
      if (letter === "R" || letter === "C") {
        const previousPath = records[++i], path = records[++i];
        if (path) files.push({ path, previousPath, change: letter === "R" ? "renamed" : "added" });
        continue;
      }
      const path = records[++i];
      if (!path) continue;
      const change: FileChangeKind = letter === "A" ? "added" : letter === "D" ? "deleted" : "modified";
      files.push({ path, change });
    }
    return files;
  }

  /** `--numstat -z`: "a\td\tpath\0", or "a\td\t\0old\0new\0" for a rename. Binary files report "-". */
  static parseNumstatZ(output: string): Map<string, { additions?: number; deletions?: number }> {
    const counts = new Map<string, { additions?: number; deletions?: number }>();
    const records = output.split("\0");
    for (let i = 0; i < records.length; i++) {
      const record = records[i];
      if (!record) continue;
      const parts = record.split("\t");
      if (parts.length < 3) continue;
      const additions = /^\d+$/.test(parts[0]) ? Number(parts[0]) : undefined, deletions = /^\d+$/.test(parts[1]) ? Number(parts[1]) : undefined;
      let path = parts.slice(2).join("\t");
      if (path === "") { i++; path = records[++i] ?? ""; }
      if (path) counts.set(path, { additions, deletions });
    }
    return counts;
  }
}

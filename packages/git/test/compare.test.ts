import { afterEach, describe, expect, it } from "vitest";
import { GitCompare } from "../src";
import { removeRoot, Repository } from "./helpers";

const roots: string[] = [];
afterEach(() => { while (roots.length) removeRoot(roots.pop()!); });

describe("GitCompare", () => {
  it("snapshots the working tree without touching the index, and diffs two snapshots", async () => {
    const repo = await Repository.make(roots);
    repo.write("a.txt", "one\ntwo\n"); repo.write(".gitignore", "ignored.txt\n");
    await repo.commitAll("Initial");
    repo.write("staged.txt", "s\n");
    await repo.run(["add", "staged.txt"]);
    const statusBefore = await repo.run(["status", "--porcelain"]);
    const compare = new GitCompare();

    const before = await compare.snapshotTree(repo.root);
    // The real index, and therefore status, is exactly as the user left it.
    expect(await repo.run(["status", "--porcelain"])).toBe(statusBefore);
    repo.write("a.txt", "one\nTWO\nthree\n");
    repo.write("new.txt", "fresh\n");
    repo.write("ignored.txt", "secret\n");
    const after = await compare.snapshotTree(repo.root);

    expect(statusBefore).toContain("A  staged.txt");
    const files = await compare.files(repo.root, before, after);
    expect(files.find((f) => f.path === "a.txt")).toEqual({ path: "a.txt", change: "modified", additions: 2, deletions: 1 });
    expect(files.find((f) => f.path === "new.txt")).toEqual({ path: "new.txt", change: "added", additions: 1, deletions: 0 });
    expect(files.some((f) => f.path === "ignored.txt")).toBe(false);

    const snapshots = await compare.snapshots(repo.root, "p", before, after, files.filter((f) => f.path === "a.txt"));
    expect(snapshots[0].lines.filter((l) => l.kind === "addition").map((l) => l.text)).toEqual(["TWO", "three"]);
  });

  it("finds the merge base with the default branch and lists branch changes against the working tree", async () => {
    const repo = await Repository.make(roots);
    repo.write("a.txt", "base\n"); await repo.commitAll("Base");
    await repo.run(["switch", "-c", "feature"]);
    repo.write("b.txt", "feature\n"); await repo.commitAll("Feature");
    repo.write("a.txt", "base\nedited\n");
    const compare = new GitCompare();
    const branch = await compare.branchBase(repo.root);
    expect(branch?.name).toBe("main");
    const files = await compare.files(repo.root, branch!.base);
    expect(files.map((f) => [f.path, f.change])).toEqual([["a.txt", "modified"], ["b.txt", "added"]]);
  });

  it("parses renames in name-status and numstat output", () => {
    expect(GitCompare.parseNameStatusZ("R100\0old.ts\0new.ts\0M\0x.ts\0")).toEqual([
      { path: "new.ts", previousPath: "old.ts", change: "renamed" }, { path: "x.ts", change: "modified" },
    ]);
    expect([...GitCompare.parseNumstatZ("1\t2\t\0old.ts\0new.ts\0-\t-\tbin.png\0")]).toEqual([
      ["new.ts", { additions: 1, deletions: 2 }], ["bin.png", { additions: undefined, deletions: undefined }],
    ]);
  });

  it("refuses anything but object names", async () => {
    await expect(new GitCompare().files("/tmp", "--output=/tmp/x")).rejects.toThrow(/Invalid comparison/);
  });
});

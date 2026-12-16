import { fireEvent, render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { GitHubRelease } from "./GitHubRelease";
it("requires a verified pushed revision and offers separate GitHub review links", async () => {
  const commit = "a".repeat(40);
  const invoke = vi
    .fn()
    .mockRejectedValueOnce("blog_release_commit_mismatch")
    .mockResolvedValue({
      repository: "example/test",
      branch: "main",
      commit,
      workflows: ["Release site.yml"],
    });
  const panel = render(<GitHubRelease site="fixture" invoke={invoke} disabled={false} />);
  panel.container.querySelector("details")!.open = true;
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(panel.getByRole("button"));
  await panel.findByRole("alert");
  expect(panel.queryAllByRole("link")).toHaveLength(0);
  fireEvent.click(panel.getByRole("button"));
  expect((await panel.findByText("Release site.yml")).getAttribute("href")).toBe(
    "https://github.com/example/test/actions/workflows/Release%20site.yml",
  );
  expect(panel.container.querySelector('a[href$="/checks"]')!.getAttribute("href")).toBe(
    "https://github.com/example/test/commit/" + commit + "/checks",
  );
  expect(invoke.mock.calls).toEqual([
    [{ action: "releaseReview", site: "fixture" }],
    [{ action: "releaseReview", site: "fixture" }],
  ]);
});

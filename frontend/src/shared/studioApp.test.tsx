import { act, useEffect } from "react";
import { expect, it, vi } from "vitest";
import { createStudioApp } from "@zicode/studio-sdk";

it("moves a single app root, refreshes its target and tears it down exactly once", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const dispose = vi.fn();
  function View({ name }: { name: string }) {
    useEffect(() => () => { dispose(); }, []);
    return <p>{name}</p>;
  }
  const first = document.createElement("main");
  const second = document.createElement("main");
  let target = "A";
  const app = createStudioApp("blog.open", () => <View name={target} />);
  try {
    expect(app.handlesCommand("mail.open")).toBe(false);
    expect(app.handlesCommand("blog.open")).toBe(true);
    await act(async () => app.renderContent(first));
    const root = first.firstChild;
    expect(first.textContent).toBe("A");
    await act(async () => app.renderContent(second));
    expect(second.firstChild).toBe(root);
    expect(first.childNodes).toHaveLength(0);
    target = "B";
    await act(() => app.setTarget());
    expect(second.textContent).toBe("B");
    expect(dispose).not.toHaveBeenCalled();
    await act(async () => app.destroy());
    app.destroy();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(second.childNodes).toHaveLength(0);
  } finally {
    await act(async () => app.destroy());
    vi.unstubAllGlobals();
  }
});

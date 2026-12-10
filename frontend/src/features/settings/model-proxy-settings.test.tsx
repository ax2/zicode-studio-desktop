import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "../../shared/i18n";
import { ModelProxySettings } from "./ModelProxySettings";

beforeEach(() => setLocale("en"));
afterEach(() => { cleanup(); setLocale("zh-CN"); });

it("loads and saves an explicit model proxy through the desktop settings commands", async () => {
  const invoke = vi.fn()
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce("http://127.0.0.1:1080");
  render(<ModelProxySettings invoke={invoke} />);
  const input = await screen.findByRole("textbox", { name: "HTTP proxy address" });
  expect(invoke).toHaveBeenCalledExactlyOnceWith("desktop_model_proxy_get");
  expect((input as HTMLInputElement).value).toBe("");

  fireEvent.change(input, { target: { value: "http://127.0.0.1:1080/" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  expect(await screen.findByText("Model proxy saved.")).toBeTruthy();
  expect(invoke).toHaveBeenNthCalledWith(2, "desktop_model_proxy_set", { proxyUrl: "http://127.0.0.1:1080/" });
  expect((input as HTMLInputElement).value).toBe("http://127.0.0.1:1080");
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("restores default behavior by saving a blank address", async () => {
  const invoke = vi.fn().mockResolvedValueOnce("http://127.0.0.1:1080").mockResolvedValueOnce(null);
  render(<ModelProxySettings invoke={invoke} />);
  const input = await screen.findByRole("textbox", { name: "HTTP proxy address" });

  fireEvent.change(input, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  await waitFor(() => expect(invoke).toHaveBeenNthCalledWith(2, "desktop_model_proxy_set", { proxyUrl: null }));
  expect(await screen.findByText("Model proxy saved.")).toBeTruthy();
});

it("keeps the draft when the desktop rejects the proxy address", async () => {
  const invoke = vi.fn().mockResolvedValueOnce(null).mockRejectedValueOnce("model_proxy_invalid");
  render(<ModelProxySettings invoke={invoke} />);
  const input = await screen.findByRole("textbox", { name: "HTTP proxy address" });

  fireEvent.change(input, { target: { value: "https://proxy.example" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  expect((await screen.findByRole("alert")).textContent).toContain("Enter a plain HTTP proxy address");
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect((input as HTMLInputElement).value).toBe("https://proxy.example");
});

it("allows a failed desktop settings read to be retried", async () => {
  const invoke = vi.fn().mockRejectedValueOnce("model_proxy_unavailable").mockResolvedValueOnce(null);
  render(<ModelProxySettings invoke={invoke} />);
  expect(await screen.findByRole("alert")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Retry" }));

  expect(await screen.findByRole("textbox", { name: "HTTP proxy address" })).toBeTruthy();
  expect(invoke.mock.calls).toEqual([
    ["desktop_model_proxy_get"], ["desktop_model_proxy_get"],
  ]);
});

it("reloads on host changes and ignores a previous host's in-flight result", async () => {
  let finishPrevious = (_value: string) => {};
  const previous = vi.fn(() => new Promise<string>((resolve) => { finishPrevious = resolve; }));
  const next = vi.fn().mockResolvedValue("http://127.0.0.1:1080");
  const view = render(<ModelProxySettings invoke={previous} />);
  expect(previous).toHaveBeenCalledExactlyOnceWith("desktop_model_proxy_get");

  view.rerender(<ModelProxySettings invoke={next} />);
  expect(await screen.findByDisplayValue("http://127.0.0.1:1080")).toBeTruthy();
  await act(async () => finishPrevious("http://127.0.0.1:9000"));
  expect(screen.queryByDisplayValue("http://127.0.0.1:9000")).toBeNull();
  expect(screen.getByDisplayValue("http://127.0.0.1:1080")).toBeTruthy();
});

it("does not show a proxy form outside the desktop host", () => {
  render(<ModelProxySettings />);
  expect(screen.queryByRole("region", { name: "Model proxy" })).toBeNull();
});

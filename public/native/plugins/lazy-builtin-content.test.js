import { expect, it, vi } from "vitest";
import { setupLazyBuiltinContent } from "./lazy-builtin-content.js";

it("keeps application commands discoverable and imports only on the first content render", async () => {
  const delegate = {
    renderContent: vi.fn((container) => { container.append("Mailbox"); }),
    executeCommand: vi.fn(),
  };
  const module = { name: "Mail" };
  const load = vi.fn(async () => module);
  const setup = vi.fn(() => delegate);
  const application = setupLazyBuiltinContent({ commandId: "mail.open", load, setup });

  expect(application.handlesCommand("mail.open")).toBe(true);
  expect(application.handlesCommand("blog.open")).toBe(false);
  application.executeCommand("mail.open");
  application.setTarget({ workspaceId: "first" });
  expect(load).not.toHaveBeenCalled();
  expect(setup).not.toHaveBeenCalled();

  const first = document.createElement("div");
  application.renderContent(first);
  expect(first.querySelector('[role="status"]')).not.toBeNull();
  await vi.waitFor(() => expect(first.textContent).toBe("Mailbox"));
  expect(setup).toHaveBeenCalledWith(module);
  expect(first.querySelector('[role="status"]')).toBeNull();

  application.deactivate();
  const second = document.createElement("div");
  application.renderContent(second);
  expect(second.textContent).toBe("Mailbox");
  expect(load).toHaveBeenCalledTimes(1);
  expect(setup).toHaveBeenCalledTimes(1);
  application.executeCommand("mail.open");
  expect(delegate.executeCommand).toHaveBeenCalledWith("mail.open", undefined);
});

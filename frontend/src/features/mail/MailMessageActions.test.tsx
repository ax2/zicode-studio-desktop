import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "../../shared/i18n";
import { MailMessageActions, MailMessageCheckbox, type MailManagementAction, useMailMessageSelection } from "./MailMessageActions";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function List({ scope, act }: { scope: string; act: (action: MailManagementAction, ids: number[]) => void }) {
  const selection = useMailMessageSelection(scope, [7, 9]);
  return <>
    <MailMessageCheckbox subject="First" {...selection.checkbox(7)} />
    <MailMessageCheckbox subject="Second" {...selection.checkbox(9)} />
    <MailMessageActions batch ids={selection.ids} onAction={act} archive trash targets={[{ id: "opaque", name: "Target" }]} />
  </>;
}

it("batches checked messages, confirms the exact trash count, and clears equal IDs on scope change", () => {
  setLocale("en");
  const act = vi.fn();
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  const { rerender } = render(<List scope="account/INBOX" act={act} />);
  fireEvent.click(screen.getByRole("checkbox", { name: "Select message: First" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select message: Second" }));
  const controls = within(screen.getByRole("region", { name: "Selected messages: 2" }));
  fireEvent.click(controls.getByRole("button", { name: "Move to Trash" }));
  expect(confirm).toHaveBeenLastCalledWith("Move 2 message(s) to Trash?");
  expect(act).not.toHaveBeenCalled();
  fireEvent.click(controls.getByRole("button", { name: "Move to Trash" }));
  expect(act).toHaveBeenLastCalledWith({ kind: "trash" }, [7, 9]);
  fireEvent.change(controls.getByRole("combobox", { name: "Move to folder" }), { target: { value: "opaque" } });
  expect(act).toHaveBeenLastCalledWith({ kind: "move", target: "opaque" }, [7, 9]);
  rerender(<List scope="account/Folder" act={act} />);
  expect(screen.queryByRole("region", { name: /Selected messages/ })).toBeNull();
  rerender(<List scope="account/INBOX" act={act} />);
  expect(screen.getByRole("checkbox", { name: "Select message: First" })).toHaveProperty("checked", false);
});

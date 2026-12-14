import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { MailAttachmentBatch, MailAttachmentBatchButton } from "./MailAttachmentBatch";
import { MailAttachments } from "./MailAttachments";
import type { Invoke } from "./index";
import { setLocale } from "../../shared/i18n";

afterEach(cleanup);

it("queues same-named attachments across messages, cancels without writes, skips and only retries the failed row", async () => {
  setLocale("en");
  const a = "a".repeat(64), b = "b".repeat(64), skip = "c".repeat(64);
  const plan = { batchId: "preview-id", rows: [
    { fileName: "invoice (2).pdf", conflict: true },
    { fileName: "invoice (3).pdf", conflict: true },
    { fileName: "skip.pdf", conflict: false },
  ] };
  const batch = vi.fn(async (request: Record<string, unknown>) => request.kind === "prepare" ? plan : null);
  let shouldFail = true;
  const download = vi.fn(async (request: Record<string, unknown>) => {
    if (request.selection === b && shouldFail) {
      shouldFail = false;
      throw new Error("mail_attachment_save_failed");
    }
    return { saved: true };
  });
  function Harness() {
    const [second, showSecond] = useState(false);
    return <MailAttachmentBatch invoke={batch as Invoke}>
      <button type="button" onClick={() => showSecond(true)}>Read second email</button>
      <MailAttachmentBatchButton />
      {second
        ? <MailAttachments key="second" message={{ accountId: "alibaba", uidValidity: 7, uid: 44 }} messageTitle="Second email"
            invoke={download as Invoke} items={[
              { id: 0, name: "invoice.pdf", size: 13, selection: b },
              { id: 1, name: "skip.pdf", size: 13, selection: skip },
            ]} />
        : <MailAttachments key="first" message={{ accountId: "gmail", id: "mail-one" }} messageTitle="First email"
            invoke={download as Invoke} items={[{ id: 0, name: "invoice.pdf", size: 13, selection: a }]} />}
    </MailAttachmentBatch>;
  }
  render(<Harness />);
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  click("Queue attachment invoice.pdf");
  click("Read second email");
  click("Queue attachment invoice.pdf");
  click("Queue attachment skip.pdf");
  click("Review queued attachments (3)");
  let dialog = await screen.findByRole("dialog", { name: "Preview attachment filenames" });
  expect(dialog.textContent).toContain("First email");
  expect(dialog.textContent).toContain("Second email");
  expect(dialog.textContent).toContain("invoice (2).pdf");
  expect(dialog.textContent).toContain("invoice (3).pdf");
  expect(within(dialog).getAllByText("Name conflict")).toHaveLength(2);
  expect(download).not.toHaveBeenCalled();
  click("Cancel");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(batch).toHaveBeenLastCalledWith({ kind: "cancel", batchId: "preview-id" });
  expect(download).not.toHaveBeenCalled();

  click("Review queued attachments (3)");
  dialog = await screen.findByRole("dialog", { name: "Preview attachment filenames" });
  fireEvent.click(within(dialog).getAllByRole("checkbox", { name: "Skip attachment" })[2]);
  click("Save selected attachments");
  await within(dialog).findByRole("alert");
  expect(batch).toHaveBeenLastCalledWith({ kind: "commit", batchId: "preview-id", indices: [0, 1] });
  expect(download.mock.calls.map(([request]) => request.selection)).toEqual([a, b]);
  expect(download.mock.calls[0][0]).toMatchObject({ accountId: "gmail", id: "mail-one", batch: { index: 0 } });
  expect(download.mock.calls[1][0]).toMatchObject({ accountId: "alibaba", uid: 44, batch: { index: 1 } });
  expect(within(dialog).getByText("Attachment skipped.")).toBeTruthy();

  click("Retry failed attachments");
  await waitFor(() => expect(within(dialog).getAllByText("Attachment saved.")).toHaveLength(2));
  expect(download.mock.calls.map(([request]) => request.selection)).toEqual([a, b, b]);
  click("Done");
  expect(screen.queryByRole("button", { name: "Review queued attachments (3)" })).toBeNull();
});

import { act, fireEvent } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createIdPhotoApp } from "./IdPhotoApp";
import * as idphotoLogic from "./idphotoLogic";
import { formatResultSize, IDPHOTO_SHEETS, IDPHOTO_TEMPLATES, templateById } from "./idphotoLogic";
import { createIdPhotoStore, type IdPhotoGateway, type IdPhotoLayoutResult } from "./idphotoStore";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function stubGateway(overrides: Partial<IdPhotoGateway> = {}): IdPhotoGateway {
  return {
    layout: vi.fn(async () => ({
      ok: true,
      fileName: "idphoto-test.png",
      url: "/v2/idphoto/file?workspaceId=ws-1&file=idphoto-test.png",
      template: "one_inch",
      templateName: "一寸",
      sheet: "6inch",
      sheetName: "6寸",
      cols: 3,
      rows: 3,
      count: 9,
      widthPx: 1205,
      heightPx: 1795,
      widthMm: 102,
      heightMm: 152,
    })),
    ...overrides,
  };
}

function createStore(gateway: IdPhotoGateway) {
  return createIdPhotoStore({
    gateway,
    getTarget: () => ({ sceneId: "programming", workspaceId: "ws-1" }),
    notify: vi.fn(),
  });
}

describe("idphoto logic", () => {
  it("exposes the core templates and print sheets", () => {
    expect(IDPHOTO_TEMPLATES.map((template) => template.id)).toContain("one_inch");
    expect(IDPHOTO_SHEETS.map((sheet) => sheet.id)).toEqual(["5inch", "6inch", "a4"]);
    expect(templateById("two_inch")?.widthMm).toBe(35);
  });

  it("formats the result summary", () => {
    expect(
      formatResultSize({ widthMm: 102, heightMm: 152, cols: 3, rows: 3 }),
    ).toContain("3列 × 3行");
  });
});

it("clears the picker after a failed read so the same photo can be selected again", async () => {
  const read = vi.spyOn(idphotoLogic, "downscaleImage").mockRejectedValue(new Error("Unreadable"));
  const app = createIdPhotoApp({
    gateway: stubGateway(),
    getTarget: () => ({ sceneId: "programming", workspaceId: "ws-1" }),
    notify: vi.fn(),
  });
  const root = document.createElement("div");
  const file = new File(["fixture"], "portrait.png");
  try {
    act(() => app.renderContent(root));
    const input = root.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error('Missing source photo picker');
    const clear = vi.spyOn(input, "value", "set");
    for (let attempt = 0; attempt < 2; attempt++) {
      await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
      expect(clear).toHaveBeenLastCalledWith("");
    }
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    act(() => app.destroy());
    read.mockRestore();
  }
});

it("opens the native original flow from the workbench and preserves output on cancellation", async () => {
  const target = { sceneId: "programming", workspaceId: "ws-1", sessionId: "s-1" };
  const result = { ok: true, url: "/v2/idphoto/file?workspaceId=ws-1&file=idphoto-test.png" };
  const invoke = vi.fn().mockResolvedValueOnce(result).mockResolvedValueOnce(null);
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  const notify = vi.fn();
  const app = createIdPhotoApp({ getTarget: () => target, notify });
  const root = document.createElement("div");
  try {
    act(() => app.renderContent(root));
    const button = root.querySelector<HTMLButtonElement>(".idphoto-generate-row button");
    expect(button?.disabled).toBe(false);
    if (!button) throw new Error("Missing original photo action");
    await act(async () => { fireEvent.click(button); });
    expect(invoke).toHaveBeenCalledWith("generate_idphoto_from_original", {
      workspaceId: "ws-1",
      options: { template: "one_inch", sheet: "6inch", background: "keep", tolerance: 48, borderPx: 2 },
    });
    const image = root.querySelector(".idphoto-result-image");
    expect(image?.getAttribute("src")).toBe(result.url);
    await act(async () => { fireEvent.click(button); });
    expect(root.querySelector(".idphoto-result-image")).toBe(image);
    expect(notify).toHaveBeenCalledTimes(1);
  } finally {
    act(() => app.destroy());
    vi.unstubAllGlobals();
  }
});

describe("idphoto store", () => {
  it("sends the photo and options to the gateway and stores the result", async () => {
    const layout = vi.fn(async () => ({
      ok: true,
      fileName: "idphoto-test.png",
      url: "/v2/idphoto/file?workspaceId=ws-1&file=idphoto-test.png",
      template: "one_inch",
      templateName: "一寸",
      sheet: "6inch",
      sheetName: "6寸",
      cols: 3,
      rows: 3,
      count: 9,
      widthPx: 1205,
      heightPx: 1795,
      widthMm: 102,
      heightMm: 152,
    }));
    const store = createStore(stubGateway({ layout }));
    store.getState().setPhoto("data:image/png;base64,AAAA", "photo.png");
    store.getState().setTemplate("two_inch");
    store.getState().setSheet("a4");
    store.getState().setBackground("red");
    store.getState().setTolerance(60);
    await store.getState().layout();
    expect(layout).toHaveBeenCalledWith({
      sceneId: "programming",
      workspaceId: "ws-1",
      image: "data:image/png;base64,AAAA",
      template: "two_inch",
      sheet: "a4",
      background: "red",
      tolerance: 60,
      borderPx: 2,
    });
    expect(store.getState().result?.count).toBe(9);
    expect(store.getState().busy).toBe(false);
  });

  it("passes a manual grid when auto fit is disabled", async () => {
    const layout = vi.fn(async () => ({ ok: true } as IdPhotoLayoutResult));
    const store = createStore(stubGateway({ layout }));
    store.getState().setPhoto("data:image/png;base64,AAAA", "photo.png");
    store.getState().setGrid(2, 4, false);
    await store.getState().layout();
    expect(layout).toHaveBeenCalledWith(
      expect.objectContaining({
        cols: 2,
        rows: 4,
      }),
    );
  });

  it("sends mixed slots instead of a single template", async () => {
    const layout = vi.fn(async () => ({ ok: true } as IdPhotoLayoutResult));
    const store = createStore(stubGateway({ layout }));
    store.getState().setPhoto("data:image/png;base64,AAAA", "photo.png");
    store.getState().setMixed(true);
    store.getState().updateSlot(0, "two_inch", 3);
    store.getState().addSlot();
    store.getState().updateSlot(1, "one_inch", 2);
    await store.getState().layout();
    expect(layout).toHaveBeenCalledWith(
      expect.objectContaining({
        slots: [
          { template: "two_inch", count: 3 },
          { template: "one_inch", count: 2 },
        ],
      }),
    );
  });

  it("sends the crop rectangle for single-template layout", async () => {
    const layout = vi.fn(async () => ({ ok: true } as IdPhotoLayoutResult));
    const store = createStore(stubGateway({ layout }));
    store.getState().setPhoto("data:image/png;base64,AAAA", "photo.png");
    store.getState().setCrop({ x: 0.1, y: 0.2, w: 0.8, h: 0.7 });
    await store.getState().layout();
    expect(layout).toHaveBeenCalledWith(
      expect.objectContaining({ crop: { x: 0.1, y: 0.2, w: 0.8, h: 0.7 } }),
    );
  });

  it("surfaces gateway errors without clearing the photo", async () => {
    const layout = vi.fn(async () => {
      throw new Error("layout failed");
    });
    const store = createStore(stubGateway({ layout }));
    store.getState().setPhoto("data:image/png;base64,AAAA", "photo.png");
    await store.getState().layout();
    expect(store.getState().error).toContain("layout failed");
    expect(store.getState().photo).toBe("data:image/png;base64,AAAA");
  });

  it("keeps the previous downloadable layout when retrying the same settings fails", async () => {
    const previous = { ok: true, fileName: "idphoto-fixture.png", url: "/v2/idphoto/file?file=idphoto-fixture.png" };
    const layout = vi.fn<IdPhotoGateway["layout"]>()
      .mockResolvedValueOnce(previous)
      .mockRejectedValueOnce(new Error("layout failed"));
    const store = createStore(stubGateway({ layout }));
    store.getState().setPhoto("data:image/png;base64,AAAA", "photo.png");
    await store.getState().layout();
    await store.getState().layout();
    expect(store.getState().error).toContain("layout failed");
    expect(store.getState().result).toEqual(previous);
  });

  it("ignores a result after the user replaces the photo while layout is running", async () => {
    const original = deferred<IdPhotoLayoutResult>();
    const store = createStore(stubGateway({ layout: vi.fn(() => original.promise) }));
    store.getState().setPhoto("data:image/png;base64,AAAA", "old.png");
    const pending = store.getState().layout();
    store.getState().setPhoto("data:image/png;base64,BBBB", "new.png");
    original.resolve({ ok: true, fileName: "idphoto-old.png", url: "/old-result.png" });
    await pending;
    expect(store.getState()).toMatchObject({ photoName: "new.png", result: null, busy: false });
  });

  it("clears the previous source and result on workspace change and ignores late receipts", async () => {
    const pendingLayout = deferred<IdPhotoLayoutResult>();
    const layout = vi.fn<IdPhotoGateway["layout"]>()
      .mockReturnValueOnce(pendingLayout.promise)
      .mockResolvedValueOnce({ ok: true, fileName: "idphoto-current.png", url: "/current-result.png" });
    const notify = vi.fn();
    let workspaceId = "ws-1";
    const store = createIdPhotoStore({
      gateway: stubGateway({ layout }), getTarget: () => ({ sceneId: "programming", workspaceId }), notify,
    });
    store.getState().setPhoto("data:image/png;base64,AAAA", "old.png");
    const pending = store.getState().layout();
    workspaceId = "ws-2";
    store.getState().setTarget();
    expect(store.getState()).toMatchObject({ photo: "", photoName: "", result: null, busy: false });
    store.getState().setPhoto("data:image/png;base64,BBBB", "current.png");
    await store.getState().layout();
    pendingLayout.resolve({ ok: true, fileName: "idphoto-old.png", url: "/old-result.png" });
    await pending;
    expect(store.getState().result?.url).toBe("/current-result.png");
    expect(notify).toHaveBeenCalledOnce();
  });

  it("ignores a photo that finishes decoding after a workspace change", async () => {
    const decoded = deferred<string>();
    const read = vi.spyOn(idphotoLogic, "downscaleImage").mockReturnValueOnce(decoded.promise);
    const layout = vi.fn<IdPhotoGateway["layout"]>();
    let workspaceId = "ws-1";
    const store = createIdPhotoStore({
      gateway: stubGateway({ layout }),
      getTarget: () => ({ sceneId: "programming", workspaceId }),
      notify: vi.fn(),
    });
    try {
      const pending = store.getState().readPhoto(new File(["fixture"], "old.png", { type: "image/png" }));
      workspaceId = "ws-2";
      store.getState().setTarget();
      decoded.resolve("data:image/png;base64,AAAA");
      await pending;
      await store.getState().layout();
      expect(store.getState().photo).toBe("");
      expect(layout).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
    }
  });

  it("blocks generation while decoding a replacement and drops the previous crop", async () => {
    const decoded = deferred<string>();
    const read = vi.spyOn(idphotoLogic, "downscaleImage").mockReturnValueOnce(decoded.promise);
    const gateway = stubGateway();
    const store = createStore(gateway);
    store.getState().setPhoto("data:image/png;base64,AAAA", "old.png");
    store.getState().setCrop({ x: 0.1, y: 0, w: 0.5, h: 0.6 });
    try {
      const pending = store.getState().readPhoto(new File(["fixture"], "next.png"));
      await store.getState().layout();
      expect(gateway.layout).not.toHaveBeenCalled();
      decoded.resolve("data:image/png;base64,BBBB");
      await pending;
      await store.getState().layout();
      expect(gateway.layout).toHaveBeenCalledOnce();
      expect(gateway.layout).toHaveBeenCalledWith(expect.objectContaining({ image: "data:image/png;base64,BBBB", crop: undefined }));
      expect(store.getState()).toMatchObject({ readingPhoto: false, photoName: "next.png", crop: null });
    } finally {
      read.mockRestore();
    }
  });

  it("keeps the reviewed image and sheet if replacement fails and accepts the same file again", async () => {
    const file = new File(["fixture"], "portrait.png");
    const read = vi.spyOn(idphotoLogic, "downscaleImage")
      .mockRejectedValueOnce(new Error("Unreadable image"))
      .mockResolvedValueOnce("data:image/png;base64,BBBB");
    const store = createStore(stubGateway());
    try {
      store.getState().setPhoto("data:image/png;base64,AAAA", "old.png");
      await store.getState().layout();
      const previous = store.getState().result;
      await store.getState().readPhoto(file);
      expect(store.getState()).toMatchObject({ result: previous, readingPhoto: false, photoName: "old.png", error: "Unreadable image" });
      await store.getState().readPhoto(file);
      expect(store.getState()).toMatchObject({ result: null, readingPhoto: false, photoName: file.name, error: "" });
    } finally {
      read.mockRestore();
    }
  });

  it("does not send a previous workspace's preview before the shell refresh arrives", async () => {
    let workspaceId = "ws-1";
    const gateway = stubGateway();
    const store = createIdPhotoStore({ gateway, getTarget: () => ({ sceneId: "programming", workspaceId }), notify: vi.fn() });
    store.getState().setPhoto("data:image/png;base64,AAAA", "old.png");
    workspaceId = "ws-2";
    await store.getState().layout();
    expect(gateway.layout).not.toHaveBeenCalled();
    expect(store.getState().photo).toBe("");
  });

  it("resetAll restores every option and clears the photo and result", async () => {
    const store = createStore(stubGateway());
    store.getState().setPhoto("data:image/png;base64,AAAA", "photo.png");
    store.getState().setTemplate("two_inch");
    store.getState().setSheet("a4");
    store.getState().setBackground("red");
    store.getState().setTolerance(90);
    store.getState().setBorderPx(5);
    store.getState().setGrid(2, 3, false);
    store.getState().setMixed(true);
    store.getState().addSlot();
    store.getState().setCrop({ x: 0.1, y: 0.2, w: 0.8, h: 0.7 });

    store.getState().resetAll();

    expect(store.getState()).toMatchObject({
      photo: "",
      photoName: "",
      templateId: "one_inch",
      sheetId: "6inch",
      background: "keep",
      tolerance: 48,
      borderPx: 2,
      cols: 0,
      rows: 0,
      autoGrid: true,
      mixed: false,
      slots: [{ template: "one_inch", count: 4 }],
      crop: null,
      busy: false,
      error: "",
      result: null,
    });
  });
});

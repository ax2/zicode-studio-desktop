import { File as FixtureFile } from "node:buffer";
import { describe, expect, it } from "vitest";
import { createBrowserDocumentContent } from "./browser-document-content.js";
import { openDroppedBrowserDocuments } from "./browser-document-drop.js";

describe("local browser document content", () => {
  it("keeps plain text as literal source including Unicode and blank lines", async () => {
    const source = "中文正文\n\n<script>alert(1)</script><img src='https://preview.invalid/remote'>";
    const content = await createBrowserDocumentContent("text", source, () => true);
    expect(content.tagName).toBe("PRE");
    expect(content.textContent).toBe(source);
    expect(content.children).toHaveLength(0);
  });

  it("renders local HTML structure and keeps active content out of the preview", async () => {
    const source = [
      "<!DOCTYPE html><html><head><title>hidden</title><style>@import 'https://preview.invalid/style';</style></head>",
      "<body><h1>本地 HTML</h1><p id='reserved'><strong>正文</strong></p>",
      "<a href='https://preview.invalid/link'>链接</a><img src='https://preview.invalid/img' onerror='alert(1)'>",
      "<form action='https://preview.invalid/forms'><input type='text' name='test'></form>",
      "<script>alert(1)</script><iframe src='https://preview.invalid/frame'></iframe></body></html>",
    ].join("");
    const content = await createBrowserDocumentContent("html", source, () => true);
    const preview = content.querySelector("article");
    expect(preview.querySelector("h1").textContent).toBe("本地 HTML");
    expect(preview.querySelector("p strong").textContent).toBe("正文");
    expect(preview.querySelector(".markdown-output-link").textContent).toBe("链接");
    expect(preview.querySelector("[id], [href], [src], [action], [style], a, style, img, form, input, script, iframe")).toBeNull();
    expect(preview.textContent).not.toContain("alert(1)");
    expect(content.querySelector("details").open).toBe(false);
    expect(content.querySelector("details > pre").textContent).toBe(source);
  });

  it("renders a dropped local HTML file without any additional file access", async () => {
    const rendered = [];
    const file = new FixtureFile(["<h2>测试标题</h2><p>本地正文</p>"], "本地 示例.html", { type: "text/html" });
    const failed = await openDroppedBrowserDocuments([file], {
      current: () => true,
      addDocument: (name, element) => rendered.push({ name, element }),
      addPdf: () => { throw new Error("HTML must use the local document viewer"); },
    });
    expect(failed).toEqual([]);
    expect(rendered).toHaveLength(1);
    expect(rendered[0].name).toBe(file.name);
    expect(rendered[0].element.querySelector("article h2").textContent).toBe("测试标题");
    expect(rendered[0].element.querySelector("details").open).toBe(false);
  });

  it("renders Markdown structure with image and link destinations inactive", async () => {
    const source = [
      "# 本地笔记", "", "- 第一行", "- 第二行", "",
      "[链接](https://preview.invalid/link)", "",
      "![图片](https://preview.invalid/image)", "",
      "<script>example</script>",
    ].join("\n");
    const content = await createBrowserDocumentContent("markdown", source, () => true);
    expect(content.querySelector("h1").textContent).toBe("本地笔记");
    expect([...content.querySelectorAll("li")].map(item => item.textContent)).toEqual(["第一行", "第二行"]);
    expect(content.querySelector(".markdown-output-link").textContent).toBe("链接");
    expect(content.querySelector("[href], [src], a, img, script")).toBeNull();
  });

  it("discards expired Markdown work and leaves PDF to the native reader", async () => {
    await expect(createBrowserDocumentContent("markdown", "# 文件", () => false)).rejects.toThrow("preview_expired");
    await expect(createBrowserDocumentContent("html", "<h1>文件</h1>", () => false)).rejects.toThrow("preview_expired");
    await expect(createBrowserDocumentContent("pdf", "bytes", () => true)).rejects.toThrow("unsupported_document_preview");
  });
});

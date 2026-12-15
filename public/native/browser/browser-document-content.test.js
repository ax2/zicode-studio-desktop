import { describe, expect, it } from "vitest";
import { createBrowserDocumentContent } from "./browser-document-content.js";

describe("local browser document content", () => {
  it.each(["html", "text"])("keeps %s as literal source including Unicode and blank lines", async kind => {
    const source = "中文正文\n\n<script>alert(1)</script><img src='https://preview.invalid/remote'>";
    const content = await createBrowserDocumentContent(kind, source, () => true);
    expect(content.tagName).toBe("PRE");
    expect(content.textContent).toBe(source);
    expect(content.children).toHaveLength(0);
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
    await expect(createBrowserDocumentContent("pdf", "bytes", () => true)).rejects.toThrow("unsupported_document_preview");
  });
});

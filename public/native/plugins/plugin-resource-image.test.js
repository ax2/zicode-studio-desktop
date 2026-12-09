// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { decodeResourceImage, imageDimensions } from "./plugin-resource-image.js";
function png(width = 10, height = 20) {
  const bytes = new Uint8Array(57), view = new DataView(bytes.buffer);
  bytes.set([137,80,78,71,13,10,26,10]); view.setUint32(8,13); bytes.set(new TextEncoder().encode("IHDR"),12);
  view.setUint32(16,width); view.setUint32(20,height); bytes.set(new TextEncoder().encode("IDAT"),37); bytes.set(new TextEncoder().encode("IEND"),49);
  return bytes;
}

function webp({ flags, chunks = [] } = {}) {
  const encoded = new Uint8Array([47, 9, 192, 4, 0]);
  const canvas = flags === undefined ? [] : [["VP8X", [flags, 0, 0, 0, 9, 0, 0, 19, 0, 0]]];
  const sections = [...canvas, ["VP8L", encoded], ...chunks];
  const bytes = new Uint8Array(12 + sections.reduce((total, [, data]) => total + 8 + data.length + data.length % 2, 0));
  const view = new DataView(bytes.buffer);
  const text = new TextEncoder();
  bytes.set(text.encode("RIFF"));
  view.setUint32(4, bytes.length - 8, true);
  bytes.set(text.encode("WEBP"), 8);
  let cursor = 12;
  for (const [type, data] of sections) {
    bytes.set(text.encode(type), cursor);
    view.setUint32(cursor + 4, data.length, true);
    bytes.set(data, cursor + 8);
    cursor += 8 + data.length + data.length % 2;
  }
  return bytes;
}
describe("predecode raster dimension bounds", () => {
  it("reads bounded PNG dimensions and rejects overflow, truncation and duplicate headers", () => {
    expect(imageDimensions(png(),"image/png")).toEqual({width:10,height:20});
    for (const bytes of [png(0,1),png(4097,1),png(4096,4096),png().subarray(0,50)]) expect(()=>imageDimensions(bytes,"image/png")).toThrow();
    const duplicate=png();duplicate.set(new TextEncoder().encode("IHDR"),37);expect(()=>imageDimensions(duplicate,"image/png")).toThrow();
  });
  it("rejects animated PNG and MIME confusion before a codec is called", () => {
    for (const type of ["acTL","fcTL","fdAT"]) {const bytes=png();bytes.set(new TextEncoder().encode(type),37);expect(()=>imageDimensions(bytes,"image/png")).toThrow();}
    expect(()=>imageDimensions(png(),"image/jpeg")).toThrow();expect(()=>imageDimensions(png(),"image/svg+xml")).toThrow();
  });
  it("keeps orientation metadata out of coordinate-sensitive PNG previews", () => {
    const original = png();
    const tagged = new Uint8Array(original.length + 12);
    tagged.set(original.subarray(0, 33));
    tagged.set(new TextEncoder().encode("eXIf"), 37);
    tagged.set(original.subarray(33), 45);
    expect(imageDimensions(tagged, "image/png")).toEqual({ width: 10, height: 20 });
    expect(() => imageDimensions(tagged, "image/png", true)).toThrow("preview_image_invalid");
    expect(imageDimensions(original, "image/png", true)).toEqual({ width: 10, height: 20 });
  });
  it("reads JPEG SOF and rejects excessive dimensions", () => {
    const bytes=new Uint8Array([255,216,255,192,0,8,8,0,20,0,10,1,255,218,0,2,255,217]);
    expect(imageDimensions(bytes,"image/jpeg")).toEqual({width:10,height:20});
    bytes[9]=32;expect(()=>imageDimensions(bytes,"image/jpeg")).toThrow();
  });
  it("reads lossless WebP and rejects animated containers and length mismatches", () => {
    const bytes=new Uint8Array(26),view=new DataView(bytes.buffer);
    bytes.set(new TextEncoder().encode("RIFF"));view.setUint32(4,18,true);bytes.set(new TextEncoder().encode("WEBPVP8L"),8);view.setUint32(16,5,true);bytes[20]=47;view.setUint32(21,9|(19<<14),true);
    expect(imageDimensions(bytes,"image/webp")).toEqual({width:10,height:20});
    bytes.set(new TextEncoder().encode("ANIM"),12);expect(()=>imageDimensions(bytes,"image/webp")).toThrow();
    view.setUint32(4,30,true);expect(()=>imageDimensions(bytes,"image/webp")).toThrow();
  });
  it("gives the crop decoder a WebP copy in stored pixel order and preserves the original", async () => {
    const plain = webp({ flags: 0x10 });
    const tagged = webp({
      flags: 0x1c,
      chunks: [["EXIF", [1, 2, 3]], ["XMP ", [4, 5]]],
    });
    const original = tagged.slice();
    const decode = vi.fn(async (blob) => {
      expect(blob.type).toBe("image/webp");
      expect(new Uint8Array(await blob.arrayBuffer())).toEqual(plain);
      throw new Error("codec_reached");
    });
    vi.stubGlobal("createImageBitmap", decode);
    try {
      await expect(decodeResourceImage(tagged, "image/webp", () => true, true)).rejects.toThrow("codec_reached");
      expect(decode).toHaveBeenCalledTimes(1);
      expect(tagged).toEqual(original);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("allows static WebP crop previews and still rejects animation", () => {
    const dimensions = { width: 10, height: 20 };
    expect(imageDimensions(webp(), "image/webp", true)).toEqual(dimensions);
    expect(imageDimensions(webp({ flags: 0x10 }), "image/webp", true)).toEqual(dimensions);
    for (const file of [
      webp({ flags: 0x08, chunks: [["EXIF", [1]]] }),
      webp({ flags: 0x04 }),
      webp({ chunks: [["EXIF", [1]]] }),
      webp({ chunks: [["XMP ", [1]]] }),
    ]) {
      expect(imageDimensions(file, "image/webp")).toEqual(dimensions);
      expect(imageDimensions(file, "image/webp", true)).toEqual(dimensions);
    }
    expect(() => imageDimensions(webp({ flags: 0x02 }), "image/webp", true)).toThrow("preview_image_invalid");
  });
});

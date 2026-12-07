export function imageDimensions(bytes: Uint8Array, mime: string, sourceCoordinates?: boolean): { width: number; height: number };
export function decodeResourceImage(bytes: Uint8Array, mime: string, isCurrent: () => boolean, sourceCoordinates?: boolean): Promise<{
  kind: "image"; blob: Blob; width: number; height: number;
}>;

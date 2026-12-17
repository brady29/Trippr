/**
 * Photos are made smaller in the browser before they're uploaded: at most 2048 px on the long side, re-encoded as
 * JPEG at 0.85. That keeps uploads quick on a phone, and drawing through a canvas drops the photo's EXIF (location,
 * camera). Safari decodes iPhone HEIC photos, so they come out as JPEG too. PDFs and anything the browser can't
 * decode are sent as they are, and the API checks them either way.
 */

export const MAX_SIDE = 2048;
export const JPEG_QUALITY = 0.85;

/** The size that fits within `max` on the long side, never larger than the original. */
export function fitWithin(width: number, height: number, max = MAX_SIDE): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** "IMG_0001.HEIC" becomes "IMG_0001.jpg". */
export function jpegName(name: string): string {
  const base = name.replace(/\.[^./\\]+$/, "") || "photo";
  return `${base}.jpg`;
}

const IMAGE_TYPE = /^image\/(jpeg|png|webp|heic|heif|gif)$/i;

/** Whether the browser should try to resize this file (images, and HEIC that some browsers report with no type). */
export function isResizable(file: Pick<File, "type" | "name">): boolean {
  return IMAGE_TYPE.test(file.type) || (!file.type && /\.(heic|heif)$/i.test(file.name));
}

async function encode(bitmap: ImageBitmap, width: number, height: number): Promise<Blob | null> {
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, width, height);
    return canvas.convertToBlob({ type: "image/jpeg", quality: JPEG_QUALITY });
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(bitmap, 0, 0, width, height);
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY));
}

/**
 * A photo as a smaller JPEG File. Falls back to the original when the browser can't decode it (HEIC outside Safari,
 * say); the API then decides.
 */
export async function resizeImage(file: File, max = MAX_SIDE): Promise<File> {
  if (!isResizable(file) || typeof createImageBitmap !== "function") return file;
  let bitmap: ImageBitmap;
  try {
    // "from-image" turns the photo upright by its EXIF orientation before the EXIF is dropped.
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return file;
  }
  try {
    const size = fitWithin(bitmap.width, bitmap.height, max);
    const blob = await encode(bitmap, size.width, size.height);
    return blob ? new File([blob], jpegName(file.name), { type: "image/jpeg", lastModified: file.lastModified }) : file;
  } finally {
    bitmap.close();
  }
}

/** Every file ready to upload: photos resized, the rest as they are. */
export function prepareUploads(files: Iterable<File>): Promise<File[]> {
  return Promise.all([...files].map((f) => resizeImage(f)));
}

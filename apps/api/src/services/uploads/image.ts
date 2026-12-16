import { AppError } from "../../errors";

/** Stored photos are at most this many pixels on the long side, like the web's resize before upload. */
export const MAX_IMAGE_SIDE = 2048;

export interface CleanImage {
  bytes: Buffer;
  mimeType: "image/jpeg";
  width: number;
  height: number;
}

/**
 * A photo ready to keep: turned upright, at most 2048 px, re-encoded as JPEG at 85, and with its metadata (EXIF
 * location, camera, XMP, IPTC) gone. The web re-encodes through a canvas already, which drops it; this makes sure.
 * HEIC can't be decoded here (sharp's prebuilt libvips leaves HEVC out), so the web sends JPEG instead.
 */
export async function cleanImage(bytes: Buffer): Promise<CleanImage> {
  const { default: sharp } = await import("sharp");
  try {
    const { data, info } = await sharp(bytes, { failOn: "error", limitInputPixels: 64_000_000 })
      .rotate()
      .resize({ width: MAX_IMAGE_SIDE, height: MAX_IMAGE_SIDE, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 85 })
      .toBuffer({ resolveWithObject: true });
    return { bytes: data, mimeType: "image/jpeg", width: info.width, height: info.height };
  } catch {
    throw new AppError(415, "file_rejected", "That photo couldn't be opened. Try a JPEG or PNG.");
  }
}

import { deflateSync } from "node:zlib";

/** Small files of each kind for the upload tests, made in memory. */

/** A PDF with `pages` page objects in the open. */
export function pdf(pages: number): Buffer {
  const kids = Array.from({ length: pages }, (_, i) => `${i + 3} 0 R`).join(" ");
  const objects = [
    `1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj`,
    `2 0 obj << /Type /Pages /Kids [${kids}] /Count ${pages} >> endobj`,
    ...Array.from({ length: pages }, (_, i) => `${i + 3} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >> endobj`),
  ];
  return Buffer.from(`%PDF-1.7\n${objects.join("\n")}\ntrailer << /Root 1 0 R >>\n%%EOF\n`, "latin1");
}

/** A PDF 1.5 whose page objects are all inside a compressed object stream. */
export function compressedPdf(pages: number): Buffer {
  const inner = Array.from({ length: pages }, () => `<< /Type /Page /Parent 2 0 R >>`).join("\n");
  const data = deflateSync(Buffer.from(inner, "latin1"));
  const head = Buffer.from(
    `%PDF-1.5\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Count ${pages} >> endobj\n` +
      `3 0 obj << /Type /ObjStm /N ${pages} /First 0 /Filter /FlateDecode /Length ${data.length} >>\nstream\n`,
    "latin1",
  );
  return Buffer.concat([head, data, Buffer.from(`\nendstream\nendobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`, "latin1")]);
}

/** A real JPEG, with EXIF (camera make and a copyright) when asked. */
export async function jpeg(options: { width?: number; height?: number; exif?: boolean } = {}): Promise<Buffer> {
  const { default: sharp } = await import("sharp");
  let image = sharp({ create: { width: options.width ?? 40, height: options.height ?? 30, channels: 3, background: { r: 200, g: 80, b: 40 } } }).jpeg();
  if (options.exif) image = image.withExif({ IFD0: { Make: "TestCam", Copyright: "Secret Place" } });
  return image.toBuffer();
}

export const png = () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
export const webp = () => Buffer.concat([Buffer.from("RIFF"), Buffer.from([0x24, 0, 0, 0]), Buffer.from("WEBPVP8 "), Buffer.alloc(16)]);
export const gif = () => Buffer.concat([Buffer.from("GIF89a"), Buffer.alloc(16)]);
/** The start of an iPhone photo: an ISO box with the heic brand. */
export const heic = () => Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypheic"), Buffer.from([0, 0, 0, 0]), Buffer.from("mif1heic"), Buffer.alloc(16)]);
/** The start of a Chrome or Firefox voice clip (EBML, doc type webm). */
export const webm = () => Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0x82, 0x84]), Buffer.from("webm"), Buffer.alloc(16)]);
/** The start of a Safari voice clip (MP4 with AAC). */
export const m4a = () => Buffer.concat([Buffer.from([0, 0, 0, 0x1c]), Buffer.from("ftypM4A "), Buffer.from([0, 0, 0, 0]), Buffer.from("M4A isommp42"), Buffer.alloc(16)]);

export interface FormPart {
  name: string;
  value?: string;
  filename?: string;
  type?: string;
  data?: Buffer;
}

/** A multipart/form-data body for app.inject. */
export function form(parts: FormPart[]): { payload: Buffer; headers: Record<string, string> } {
  const boundary = `----gadaboo${Math.random().toString(16).slice(2)}`;
  const chunks: Buffer[] = [];
  for (const p of parts) {
    const disposition = `form-data; name="${p.name}"${p.filename !== undefined ? `; filename="${p.filename}"` : ""}`;
    const head = `--${boundary}\r\nContent-Disposition: ${disposition}\r\n${p.data ? `Content-Type: ${p.type ?? "application/octet-stream"}\r\n` : ""}\r\n`;
    chunks.push(Buffer.from(head), p.data ?? Buffer.from(p.value ?? ""), Buffer.from("\r\n"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(chunks), headers: { "content-type": `multipart/form-data; boundary=${boundary}` } };
}

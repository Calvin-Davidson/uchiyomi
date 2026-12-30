// A ceiling on how far untrusted image bytes may decode.
//
// sharp's default `limitInputPixels` is 268 megapixels, which for a formats like AVIF, PNG or lossless WebP a
// few hundred bytes on the wire can reach -- and 268 MP of RGBA is gigabytes of resident memory while it is
// decoded and resized. A cover whose URL the caller chose (`/img/sources/cover?u=`), an uploaded page, or a
// page a source served are all decoded here, so each `sharp()` on bytes we did not create gets a cap.
import sharp from 'sharp';

/**
 * Pages (and anything derived from a library page: thumbnails, hero crops, dimensions, hashes). Generous on
 * purpose: the reader supports very tall webtoon strips (lib/library.ts up to JPEG_MAX_SIDE = 65535 px, ~105 MP
 * at a normal width), so a page cap below that would refuse real chapters. 120 MP still blocks sharp's 268 MP
 * default, which is the memory bomb.
 */
export const MAX_PAGE_PIXELS = 120_000_000;

/** Covers and icons. A cover is never a long strip, so this is far tighter -- ~40 MP, about 160 MB of RGBA. */
export const MAX_COVER_PIXELS = 40_000_000;

/**
 * `sharp()` for bytes this server did not create. Defaults to the page cap; pass MAX_COVER_PIXELS (or any
 * SharpOptions) for a cover/icon. Never use it for our own `{ create: … }` canvases or already-decoded raw
 * pixel buffers -- those are bounded already, and this would only get in the way.
 */
export function openImage(input: Buffer, opts: sharp.SharpOptions = {}): sharp.Sharp {
  return sharp(input, { limitInputPixels: MAX_PAGE_PIXELS, ...opts });
}

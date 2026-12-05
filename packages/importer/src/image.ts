/**
 * The image type a file's bytes start with: PNG, JPEG or WebP, the only kinds a listing's screenshots and icons can be
 * (the app's Send for review, `halfdesk publish`, and the images the app shows from the marketplace). Null otherwise.
 */
export function imageType(data: Uint8Array): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  const starts = (bytes: number[], at = 0) => bytes.every((byte, index) => data[at + index] === byte);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  return null;
}

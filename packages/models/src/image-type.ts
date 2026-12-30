const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff]);

/** 从开头几个字节认出图片的格式。收进来的图只有这三种。 */
export function imageTypeOf(image: Uint8Array): 'png' | 'jpeg' | 'webp' {
  const start = Buffer.from(image.subarray(0, 4));
  if (start.equals(PNG)) return 'png';
  return start.subarray(0, 3).equals(JPEG) ? 'jpeg' : 'webp';
}

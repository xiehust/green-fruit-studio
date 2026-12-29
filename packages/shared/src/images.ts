export const IMAGE_CONTENT_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type ImageContentType = (typeof IMAGE_CONTENT_TYPES)[number];

export interface ImageInfo {
  contentType: ImageContentType;
  byteSize: number;
  /** 按照片方向信息转正之后的尺寸。 */
  width: number;
  height: number;
}

export const mediaUrl = (id: string) => `/api/media/${id}`;

/** 小图只有这几种宽度，按原来的比例缩小，不放大。写死几种，缓存才用得上，也不会被要求做出无数张。 */
export const THUMBNAIL_WIDTHS = [160, 320, 640] as const;
export type ThumbnailWidth = (typeof THUMBNAIL_WIDTHS)[number];
/**
 * 图片缩小之后的样子，或者视频里的一帧。列表里都用它，不要用原图。atMs 是从视频的哪里取，几个镜头
 * 合成一段时，各取自己那一截的开头。
 */
export const thumbnailUrl = (id: string, width: ThumbnailWidth, atMs = 0) =>
  `/api/media/${id}/thumbnail?width=${width}${atMs > 0 ? `&at=${atMs}` : ''}`;
/** 只能取整十分之一秒的地方，和镜头的时长一样细。 */
export const THUMBNAIL_STEP_MS = 100;

const MB = 1024 * 1024;

/** MiniMax H3 对参考图的要求，见 docs/research/minimax-api.md。过大的由系统缩小，其余要换图。 */
export const H3_IMAGE_LIMITS = { minSide: 256, maxSide: 5760, maxRatio: 2.5 };

/**
 * 能上传的图片。前三项取自第一选择 HappyWan 对参考图的要求，见 docs/research/video-model-apis.md；
 * 总像素是我们自己的限制，防止很小的文件解压后占满内存，足够放下 5000×5000。
 */
export const IMAGE_LIMITS = {
  maxBytes: 30 * MB,
  minSide: 240,
  maxSide: 8000,
  maxRatio: 8,
  maxPixels: 25_000_000,
};

/** 图片不能用的原因，可以直接显示给用户。没有问题时返回 null。 */
export function imageProblem({ width, height }: Pick<ImageInfo, 'width' | 'height'>) {
  const size = `这张图是 ${width}×${height} 像素`;
  const { minSide, maxSide, maxRatio, maxPixels } = IMAGE_LIMITS;
  if (Math.min(width, height) < minSide) return `${size}，太小。宽和高都至少要 ${minSide} 像素`;
  if (Math.max(width, height) > maxSide) return `${size}，太大。宽和高都不能超过 ${maxSide} 像素`;
  if (width * height > maxPixels) {
    return `${size}，太大。总共不能超过 ${maxPixels / 10_000} 万像素，例如 5000×5000`;
  }
  if (Math.max(width, height) / Math.min(width, height) > maxRatio) {
    return `${size}，太窄长。长边不能超过短边的 ${maxRatio} 倍`;
  }
  return null;
}

/** 各视频模型的要求。不满足时仍然可以上传，但要告诉用户。 */
export function imageWarnings({ contentType, width, height }: ImageInfo): string[] {
  const shorter = Math.min(width, height);
  const ratio = Math.max(width, height) / shorter;
  const { minSide, maxRatio } = H3_IMAGE_LIMITS;
  const checks: [string, (string | false)[]][] = [
    [
      'MiniMax H3',
      [
        shorter < minSide && `宽和高都至少要 ${minSide} 像素`,
        ratio > maxRatio && `长边不能超过短边的 ${maxRatio} 倍`,
      ],
    ],
    [
      '可灵 4.0',
      [
        contentType === 'image/webp' && '只收 PNG 和 JPEG',
        shorter < 300 && '宽和高都至少要 300 像素',
        ratio > 2.5 && '长边不能超过短边的 2.5 倍',
      ],
    ],
  ];
  return checks.flatMap(([model, reasons]) => {
    const failed = reasons.filter((reason) => reason !== false);
    return failed.length > 0 ? [`不能直接用于 ${model}：${failed.join('，')}`] : [];
  });
}

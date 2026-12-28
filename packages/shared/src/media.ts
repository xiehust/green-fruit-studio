import { IMAGE_CONTENT_TYPES } from './images.ts';

export const AUDIO_CONTENT_TYPES = ['audio/wav', 'audio/mpeg'] as const;
export type AudioContentType = (typeof AUDIO_CONTENT_TYPES)[number];
export const VIDEO_CONTENT_TYPES = ['video/mp4'] as const;
export type VideoContentType = (typeof VIDEO_CONTENT_TYPES)[number];

export const MEDIA_CONTENT_TYPES = [
  ...IMAGE_CONTENT_TYPES,
  ...AUDIO_CONTENT_TYPES,
  ...VIDEO_CONTENT_TYPES,
] as const;
export type MediaContentType = (typeof MEDIA_CONTENT_TYPES)[number];

import { IMAGE_CONTENT_TYPES } from './images.ts';

export const AUDIO_CONTENT_TYPES = ['audio/wav', 'audio/mpeg'] as const;
export type AudioContentType = (typeof AUDIO_CONTENT_TYPES)[number];
/**
 * 自己上传的录音。先统一转成 WAV 再保存，所以手机录的 M4A 也行，录音里的位置之类的信息也不会留下。
 * 一个生成段最长 30 秒，更长的录音用不上。
 */
export const RECORDING_LIMITS = { maxBytes: 30 * 1024 * 1024, minMs: 300, maxMs: 30_000 };
export const RECORDING_FORMATS = 'WAV、MP3 或 M4A';
/** 选文件时先只列这些。服务器按内容判断，不看扩展名。 */
export const RECORDING_ACCEPT = '.wav,.mp3,.m4a,audio/wav,audio/mpeg,audio/mp4,audio/x-m4a';

/** 背景音乐另外收 FLAC，没有压坏的音乐多半是它。 */
export const MUSIC_FORMATS = 'WAV、MP3、M4A 或 FLAC';
export const MUSIC_ACCEPT = `${RECORDING_ACCEPT},.flac,audio/flac,audio/x-flac`;

export const VIDEO_CONTENT_TYPES = ['video/mp4'] as const;
export type VideoContentType = (typeof VIDEO_CONTENT_TYPES)[number];

export const MEDIA_CONTENT_TYPES = [
  ...IMAGE_CONTENT_TYPES,
  ...AUDIO_CONTENT_TYPES,
  ...VIDEO_CONTENT_TYPES,
] as const;
export type MediaContentType = (typeof MEDIA_CONTENT_TYPES)[number];

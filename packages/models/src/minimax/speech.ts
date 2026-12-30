import type { MinimaxSite } from '@green-fruit/shared';
import type { ModelRuntime } from '../sand-ai/settings.ts';
import { NoAudioError, SPEECH_28_HD, type SpeechVendor } from '../speech.ts';
import { askMinimax, OUTPUT_BLOCKED } from './api.ts';
import { minimaxText, minimaxVoiceSetting } from './delivery.ts';
import { minimaxVoiceId } from './voice-id.ts';

/** 最多等这么久。要比 compose.yaml 里停止时等的 3 分钟短，停止时才等得到结果。 */
const TIMEOUT_MS = 170_000;
/** 声音是写成十六进制放在回答里的，比文件大一倍。一万个字符念出来大约半小时，不会这么长。 */
const ANSWER_MAX_BYTES = 256 * 1024 * 1024;

export interface MinimaxSpeechOptions {
  runtime: Pick<ModelRuntime, 'minimax' | 'allowedHosts' | 'resolve'>;
  site: MinimaxSite;
  key: string;
  timeoutMs?: number;
}

/** 同步语音合成，POST /v1/t2a_v2。依据见 docs/research/minimax-api.md。 */
export function createMinimaxSpeechVendor(options: MinimaxSpeechOptions): SpeechVendor {
  const { runtime, site, key, timeoutMs = TIMEOUT_MS } = options;
  return {
    model: SPEECH_28_HD.model,
    simulated: false,
    async synthesize({ text, voiceId, delivery = {} }) {
      const { body, code } = await askMinimax(
        runtime,
        { site, key },
        {
          method: 'POST',
          path: '/v1/t2a_v2',
          timeoutMs,
          maxBytes: ANSWER_MAX_BYTES,
          body: {
            model: SPEECH_28_HD.model,
            text: minimaxText(text, delivery.sounds),
            stream: false,
            voice_setting: { voice_id: minimaxVoiceId(voiceId), ...minimaxVoiceSetting(delivery) },
            audio_setting: { sample_rate: 44_100, format: 'wav', channel: 1 },
            output_format: 'hex',
            aigc_watermark: false,
          },
        },
        { passes: [OUTPUT_BLOCKED] },
      );
      if (code === OUTPUT_BLOCKED) {
        throw new NoAudioError(`供应商的内容审核没有通过做好的声音，请修改台词（${code}）`);
      }
      const { audio } = (body.data ?? {}) as { audio?: unknown };
      if (typeof audio !== 'string' || !/^(?:[0-9a-f]{2})+$/i.test(audio)) {
        throw new NoAudioError('供应商说做好了，但是没有给声音');
      }
      const { audio_length: durationMs, usage_characters: characters } = (body.extra_info ??
        {}) as Record<string, unknown>;
      return {
        audio: Buffer.from(audio, 'hex'),
        characters: positive(characters) ?? 0,
        durationMs: positive(durationMs),
      };
    },
  };
}

const positive = (value: unknown) =>
  Number.isSafeInteger(value) && (value as number) > 0 ? (value as number) : undefined;

/** 查一次系统音色，看密钥能不能用。不合成，不花钱。 */
export async function checkMinimaxKey(
  runtime: MinimaxSpeechOptions['runtime'],
  account: { site: MinimaxSite; key: string },
  signal?: AbortSignal,
): Promise<{ ok: boolean; message: string }> {
  try {
    const { body } = await askMinimax(runtime, account, {
      method: 'POST',
      path: '/v1/get_voice',
      body: { voice_type: 'system' },
      timeoutMs: 30_000,
      ...(signal ? { signal } : {}),
    });
    const count = Array.isArray(body.system_voice) ? body.system_voice.length : 0;
    return { ok: true, message: `密钥可以用，这个账号有 ${count} 个系统音色` };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { ok: false, message: error instanceof Error ? error.message : '没有连上' };
  }
}

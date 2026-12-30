import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runFfmpeg } from '@green-fruit/media';

type Format = 'wav' | 'mp3' | 'm4a' | 'flac';

/** 一段能听到声音的录音。默认和手机一样是立体声，带着地点信息。 */
export async function makeRecording({
  format = 'wav' as Format,
  seconds = 1.5,
  options = [] as string[],
} = {}): Promise<Buffer> {
  const directory = await mkdtemp(join(tmpdir(), 'green-fruit-recording-'));
  try {
    const path = join(directory, `recording.${format}`);
    await runFfmpeg(
      [
        ...['-f', 'lavfi', '-i', `sine=frequency=330:sample_rate=44100:duration=${seconds}`],
        ...['-ac', '2', '-metadata', 'location=+31.23+121.47/', '-metadata', 'title=家里录的'],
        ...options,
      ],
      path,
    );
    return await readFile(path);
  } finally {
    await rm(directory, { recursive: true });
  }
}

import { writeFile } from 'node:fs/promises';

/** 写成 16 位的 WAV。几个声道的采样交错放。 */
export async function writeWav(
  output: string,
  samples: Float32Array,
  { rate, channels }: { rate: number; channels: number },
): Promise<void> {
  const header = Buffer.alloc(44);
  const bytes = samples.length * 2;
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + bytes, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(bytes, 40);
  const body = Int16Array.from(samples, (one) =>
    Math.round(Math.max(-1, Math.min(1, one)) * 32_767),
  );
  await writeFile(output, Buffer.concat([header, Buffer.from(body.buffer)]));
}

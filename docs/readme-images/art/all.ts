import { SHEET_CELLS, SHEET_SIZE } from '@green-fruit/shared';
import sharp from 'sharp';
import { SCENES } from '../story.ts';
import { draw } from './draw.ts';
import { ferry, HEIGHT, marsh, WIDTH } from './places.ts';
import { PORTRAITS } from './portraits.ts';
import { SHOTS } from './shots.ts';

/** 把《灯渡》要用的图都画好，at 写明每一张放在哪里。几张一起画，一共十几秒。 */
export async function drawAll(at: (name: string) => string): Promise<void> {
  const wide = { width: WIDTH, height: HEIGHT };
  const places = [
    { to: at('ferry-1'), ...wide, body: ferry() },
    { to: at('ferry-2'), ...wide, body: ferry({ lamps: 90, seed: 23 }) },
    { to: at('marsh-1'), ...wide, body: marsh() },
    { to: at('marsh-2'), ...wide, body: marsh({ boat: false, fireflies: 80 }) },
  ];
  const portraits = Object.entries(PORTRAITS).map(([name, body]) => ({
    ...{ to: at(name), width: 1200, height: 1800, body: body(), vignette: 0.06 },
  }));
  const shots = SCENES.flatMap(({ shots }) => shots).flatMap(({ takes }, index) =>
    Array.from({ length: takes }, (_, take) => ({
      ...{ to: at(`shot-${index + 1}-${take + 1}`), ...wide },
      body: SHOTS[index + 1]?.(take + 1) ?? '',
    })),
  );
  const half = Math.ceil(shots.length / 3);
  await Promise.all([
    draw([...places, ...portraits]),
    ...[0, 1, 2].map((part) => draw(shots.slice(part * half, (part + 1) * half))),
  ]);
  for (const who of ['girl', 'fox']) await sheet(at, who);
}

/** 三视图：正面、侧面、脸部特写并排一张。第二套调子暖一点，看得出不是同一张。 */
async function sheet(at: (name: string) => string, who: string) {
  const panels = await Promise.all(
    SHEET_CELLS.map(async ({ purpose, left, width }) => ({
      input: await sharp(at(`${who}-${purpose}`))
        .resize(width, SHEET_SIZE.height, { fit: 'cover' })
        .toBuffer(),
      ...{ left, top: 0 },
    })),
  );
  const whole = await sharp({ create: { ...SHEET_SIZE, channels: 3, background: '#fff' } })
    .composite(panels)
    .jpeg({ quality: 94 })
    .toBuffer();
  await sharp(whole).toFile(at(`${who}-sheet-1`));
  await sharp(whole)
    .modulate({ brightness: 0.94, saturation: 1.18, hue: -8 })
    .toFile(at(`${who}-sheet-2`));
}

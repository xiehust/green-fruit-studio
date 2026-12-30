import { expect, test, vi } from 'vitest';
import { cameraOf, encodeTrack } from '../src/index.ts';
import { BODY_PARTS, CHEST, HEAD, LEFT_FOOT, make, placeOf } from './support.ts';

vi.setConfig({ testTimeout: 60_000 });
const CAMERA = 'camera(1, { look: [0, 1, 0], distance: 9 })';

test('跳高一点只改一个数，别的时候都不变', async () => {
  const jump = (up: number) =>
    make(`person('甲').jump([1, 2], [2, 0], { up: ${up} })\n${CAMERA}`, 3);
  const [low, high] = [(await jump(0.6)).track, (await jump(1.6)).track];
  const top = (track: typeof low) =>
    Math.max(...Array.from({ length: 24 }, (_, n) => placeOf(track, 1 + n / 24, HEAD).y));
  expect(top(high) - top(low)).toBeCloseTo(1, 1);
  for (const at of [0, 0.5, 2.9]) {
    expect(placeOf(high, at, HEAD)).toEqual(placeOf(low, at, HEAD));
  }
  // 落在写的地方，踩在地上。
  expect(placeOf(high, 2.9, CHEST).x).toBeCloseTo(2, 1);
});

test('走路时踩在地上的脚不打滑', async () => {
  const { track } = await make(`person('甲', { at: [-2, 0] }).walk([0, 3], [2, 0])\n${CAMERA}`, 3);
  const steps: number[] = [];
  for (let frame = 12; frame < 60; frame += 1) {
    const [now, next] = [frame, frame + 1].map((one) => placeOf(track, one / 24, LEFT_FOOT));
    // 只看贴着地的时候。
    if (now && next && now.y < 0.06 && next.y < 0.06) steps.push(Math.abs(next.x - now.x));
  }
  expect(steps.length).toBeGreaterThan(8);
  expect(Math.max(...steps)).toBeLessThan(0.02);
});

test('上台阶时身子跟着升高，走到顶是那么高；不写高度的就贴着地面', async () => {
  const { track } = await make(
    `stairs([0, 0], [2, 1, 0])\nperson('甲', { at: [-1, 0] }).walk([0, 3], [1.9, 0])\n${CAMERA}`,
    3,
  );
  const rise = placeOf(track, 2.95, HEAD).y - placeOf(track, 0, HEAD).y;
  expect(rise).toBeCloseTo(1, 1);
});

test('走向一个人时在他面前停下，追着跑也知道他那时候在哪里；两个人都写走向对方就说明', async () => {
  const { track } = await make(
    `const a = person('甲', { at: [-3, 0] }); const b = person('乙', { at: [0, 0], face: a })
     b.walk([0, 1], [2, 0]); a.run([0, 2], b, { gap: 1 })\n${CAMERA}`,
    2,
  );
  const [a, b] = [placeOf(track, 1.95, CHEST), placeOf(track, 1.95, BODY_PARTS + CHEST)];
  expect(b.x - a.x).toBeCloseTo(1, 0);
  await expect(
    make(
      `const a = person('甲'); const b = person('乙', { at: [3, 0] }); a.walk([0, 1], b); b.walk([0, 1], a)\n${CAMERA}`,
      2,
    ),
  ).rejects.toThrow('两个人都写着走向对方');
});

test('东西递过去之后在另一个人手里；手里没有东西时说明', async () => {
  const { track } = await make(
    `const a = person('甲', { at: [-0.5, 0] }); const b = person('乙', { at: [0.5, 0], face: a })
     a.hold('ball'); a.give([0.5, 1.5], b); b.walk([1.6, 2.6], [3, 0])\n${CAMERA}`,
    3,
  );
  const ball = BODY_PARTS * 2;
  expect(Math.abs(placeOf(track, 0.2, ball).x - placeOf(track, 0.2, CHEST).x)).toBeLessThan(0.7);
  const after = placeOf(track, 2.8, ball).x - placeOf(track, 2.8, BODY_PARTS + CHEST).x;
  expect(Math.abs(after)).toBeLessThan(0.7);
  await expect(
    make(`const a = person('甲'); const b = person('乙'); a.give([0, 1], b)\n${CAMERA}`, 2),
  ).rejects.toThrow('手里没有东西');
});

test('切镜的时间照这一段的镜头，不用写；少写、多写一个镜头，或者写到别的镜头里去，都说明', async () => {
  const two = (rest: string) =>
    make(`person('甲')\ncamera(1, { look: [0, 1, 0], angle: 0 })\n${rest}`, 1.5, 2);
  const { track } = await two(
    'camera(2, { look: [0, 1, 0], angle: 90 }).to([2, 3], { height: 3 })',
  );
  expect(track.cuts).toEqual([36]);
  expect(cameraOf(track, 35).at[2]).toBeCloseTo(5);
  expect(cameraOf(track, 36).at[0]).toBeCloseTo(5);
  expect(cameraOf(track, 83).at[1]).toBeCloseTo(3);
  await expect(two('')).rejects.toThrow('第 2 个镜头（1.5～3.5 秒）没有写怎么拍');
  await expect(
    two('camera(2, { look: [0, 1, 0] })\ncamera(3, { look: [0, 1, 0] })'),
  ).rejects.toThrow('只有 2 个镜头');
  await expect(two('camera(2, { look: [0, 1, 0] }).to([0, 1], { height: 3 })')).rejects.toThrow(
    '不在第 2 个镜头',
  );
});

test('镜头绕着人转、跟着人走，低一点只改 height', async () => {
  const film = (height: number) =>
    make(
      `const a = person('甲', { at: [-3, 0] }); a.run([0, 2], [3, 0])
       camera(1, { look: a, angle: 0, distance: 4, height: ${height} }).to([0, 2], { angle: 90 })`,
      2,
    );
  const [{ track }, { track: lower }] = [await film(1.4), await film(0.4)];
  const end = cameraOf(track, 47);
  expect(end.at[0] - end.look[0]).toBeCloseTo(4, 1);
  expect(end.look[0]).toBeCloseTo(3, 1);
  expect(cameraOf(lower, 47).at[1]).toBeCloseTo(0.4);
  expect(cameraOf(lower, 47).at[0]).toBeCloseTo(end.at[0]);
});

test('写了 against 的，兵器停在挡着的胳膊上，对方跪下去也跟着压；没有写的穿过去，会提醒', async () => {
  const strike = (more: string) =>
    make(
      `const a = person('甲', { at: [-0.6, 0] }); const b = person('乙', { at: [0.6, 0], face: a })
       a.hold('staff', { hands: 2 }); a.swing([0.5, 1.5], 'overhead'${more})
       b.block([0.4, 0.9], { high: true }); b.kneel([2, 2.5])\n${CAMERA}`,
      3,
    );
  const [stopped, through] = [await strike(', { against: b }'), await strike('')];
  // 棍子的中间有多高。棍子是两个人后面的第一件东西。
  const middle = ({ track }: typeof stopped, at: number) => placeOf(track, at, BODY_PARTS * 2).y;
  expect(middle(stopped, 0.8)).toBeCloseTo(middle(through, 0.8), 5);
  expect(middle(stopped, 1.6)).toBeGreaterThan(middle(through, 1.6) + 0.3);
  expect(middle(stopped, 2.8)).toBeLessThan(middle(stopped, 1.9) - 0.15);
  expect(stopped.notes).toEqual([]);
  expect(through.notes).toEqual([
    '甲的 swing [0.5,1.5] 从挡着的乙身上穿过去了，要架住就加上 against',
  ]);
  const far = await make(
    `const a = person('甲', { at: [-3, 0] }); const b = person('乙', { at: [2, 0] })
     a.hold('blade'); a.swing([0, 1], 'left', { against: b })\n${CAMERA}`,
    1,
  );
  expect(far.notes).toEqual([expect.stringMatching(/没有碰到乙，最近还差 \d\.\d 米/)]);
});

test('树、柱子往写的那一边倒下，越倒越快，底下那一头还在原地；第一次就写 grow: 0 的是缩回去', async () => {
  const { track } = await make(
    `pole([0, 0], [0, 4, 0]).move([1, 2], { fall: 'right' })
     box([0, -3], { size: [1, 3, 1] }).move([1, 2], { fall: 'away' })
     pole([0, 1, 3], [4, 1, 3]).move([1, 2], { grow: 0 })\n${CAMERA}`,
    3,
  );
  // 正中间在哪里：四米的杆子，倒平之后在两米远的地上。
  expect(placeOf(track, 0.9, 0)).toMatchObject({ x: 0, y: 2 });
  expect(placeOf(track, 1.5, 0).x).toBeLessThan(0.9);
  const down = placeOf(track, 2.5, 0);
  expect([down.x, down.y]).toEqual([expect.closeTo(2, 2), expect.closeTo(0, 2)]);
  // 盒子绕着那一边的棱倒，躺平之后高度是半个厚。
  const box = placeOf(track, 2.5, 1);
  expect([box.y, box.z]).toEqual([expect.closeTo(0.5, 2), expect.closeTo(-5, 2)]);
  expect(placeOf(track, 0.5, 2).x).toBeCloseTo(2, 2);
  expect(placeOf(track, 2.5, 2).x).toBeCloseTo(0, 2);
});

test('自己摆关节：一个样子、几个样子、按时间算的都行', async () => {
  const { track } = await make(
    `const a = person('甲')
     a.pose([0, 0.5], { rightArm: { raise: 180 } })
     a.pose([1, 2], (u) => ({ hips: { down: u * 0.4 } }))\n${CAMERA}`,
    2,
  );
  // 第一个人的右手，是最后一个部件。
  const hand = BODY_PARTS - 1;
  expect(placeOf(track, 0.6, hand).y).toBeGreaterThan(placeOf(track, 0.6, HEAD).y);
  expect(placeOf(track, 1.95, HEAD).y).toBeLessThan(placeOf(track, 0.9, HEAD).y - 0.3);
});

test('看得出来的毛病写成提醒：谁不在画面里，谁和谁叠在一起', async () => {
  const { notes } = await make(
    `const a = person('甲'); const b = person('乙', { at: [0.05, 0] }); a.run([1, 3], [30, 0])
     camera(1, { look: b, distance: 4 })`,
    3,
  );
  expect(notes).toEqual([
    expect.stringMatching(/^甲在 [\d.]+～3 秒不在画面里$/),
    '甲和乙在 0 秒叠在一起了，离开一点',
  ]);
});

test('存成文件再读出来一模一样；坏了的、半截的不当成好的', async () => {
  const { track, bytes } = await make(`person('甲').walk([0, 1], [1, 0])\n${CAMERA}`, 1);
  expect(Buffer.compare(encodeTrack(track), bytes)).toBe(0);
  const { decodeTrack } = await import('../src/index.ts');
  expect(() => decodeTrack(bytes.subarray(0, bytes.length - 8))).toThrow('不完整');
  expect(() => decodeTrack(new TextEncoder().encode('<html>\n\n'))).toThrow('不是白模');
});

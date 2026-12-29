import { expect, test } from 'vitest';
import { createViewing } from '../src/viewing.ts';

const id = () => crypto.randomUUID();
const at = (path: string) => ({ path, workId: id(), episodeId: id(), shotId: null, tab: null });

test('几个窗口时，用最近有操作的那个；关掉的不算', () => {
  let now = Date.parse('2027-01-01T08:00:00Z');
  const { report, readViewing } = createViewing(() => now);
  const me = { id: 'me', sessionId: 'mine' };
  expect(readViewing()).toBeNull();
  const [left, right] = [at('/episodes/1'), at('/episodes/2')];
  report(me, 'left', left);
  now += 1000;
  report(me, 'right', right);
  expect(readViewing()).toEqual({ ...right, at: '2027-01-01T08:00:01.000Z' });
  now += 1000;
  report(me, 'left', left);
  expect(readViewing()).toEqual({ ...left, at: '2027-01-01T08:00:02.000Z' });
  report(me, 'left', null);
  expect(readViewing()?.path).toBe('/episodes/2');
});

test('能只看一个人的；退出登录后不算；一次登录记的窗口有上限', () => {
  const { report, readViewing, forgetSession, sessionIds } = createViewing();
  report({ id: 'me', sessionId: 'mine' }, 'w', at('/works'));
  report({ id: 'other', sessionId: 'theirs' }, 'w', at('/members'));
  expect(readViewing()?.path).toBe('/members');
  expect(readViewing('me')?.path).toBe('/works');
  expect(readViewing('nobody')).toBeNull();
  forgetSession('theirs');
  expect(readViewing()?.path).toBe('/works');
  for (let count = 0; count < 200; count += 1) {
    report({ id: 'other', sessionId: 'theirs' }, `${count}`, at('/works'));
  }
  expect(sessionIds()).toEqual(['mine', 'theirs']);
  for (let count = 199; count >= 150; count -= 1) {
    report({ id: 'other', sessionId: 'theirs' }, `${count}`, null);
  }
  expect(readViewing('other')).toBeNull();
});

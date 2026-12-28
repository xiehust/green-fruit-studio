import { expect, type Page, test } from '@playwright/test';
import { openReadyShot, save } from './support.ts';

const SLOW = { timeout: 30_000 };
const candidate = (page: Page, number: number) =>
  page.getByRole('article', { name: `候选 ${number}`, exact: true });
async function generate(page: Page, count: number) {
  await page.getByRole('button', { name: /^生成视频，/ }).click();
  await expect(candidate(page, count)).toBeVisible(SLOW);
}

test('确认改动不影响后不再提示，再改又提示；取消选用后候选还在', async ({ page }) => {
  await openReadyShot(page, { name: '继续用' });
  await generate(page, 1);
  await page.getByRole('button', { name: '选用候选 1' }).click();
  await page.getByLabel('动作').fill('放下伞');
  await save(page);
  const first = candidate(page, 1);
  await expect(first).toContainText('可能过期：动作改了');
  await first.getByRole('button', { name: '改动不影响，继续用' }).click();
  await expect(first).toContainText('生成后改动过（动作改了），admin 确认不影响');
  await expect(first).not.toContainText('可能过期');
  await page.getByLabel('景别').selectOption('特写');
  await save(page);
  await expect(first).toContainText('可能过期：景别改了；动作改了');

  await page.getByLabel('景别').selectOption('不指定');
  await page.getByLabel('动作').fill('抬起伞沿');
  await save(page);
  await expect(first.locator('.badge')).toHaveText(['已选用']);
  await first.getByRole('button', { name: '取消选用' }).click();
  await expect(first.locator('.badge')).toHaveCount(0);
  await expect(first.locator('video')).toBeVisible();
});

test('别处刚换过选用时不会覆盖，提示先看最新的', async ({ page, context }) => {
  await openReadyShot(page, { name: '选用冲突' });
  await generate(page, 1);
  await generate(page, 2);
  const other = await context.newPage();
  await other.goto(page.url());
  await other.getByRole('button', { name: '选用候选 2' }).click();
  await expect(candidate(other, 2)).toContainText('已选用');
  await page.getByRole('button', { name: '选用候选 1' }).click();
  await expect(page.getByRole('alert')).toContainText('选用的候选刚被改过，没有更换');
  await expect(candidate(page, 2)).toContainText('已选用');
});

test('配音能选回更早的一次；台词改了可以确认继续用', async ({ page }) => {
  await openReadyShot(page, { name: '配音候选' });
  await page.getByRole('button', { name: '加一句台词' }).click();
  await page.getByLabel('台词原文').fill('你来了。');
  await save(page);
  const speech = page.getByRole('region', { name: '配音', exact: true });
  const take = (number: number) =>
    speech.getByRole('article', { name: new RegExp(`^配音候选 ${number}：`) });
  await speech.getByRole('button', { name: /^生成 1 句/ }).click();
  await expect(take(1)).toContainText('自动用最新的', SLOW);
  await speech.getByRole('button', { name: /^重做/ }).click();
  await expect(take(2)).toContainText('自动用最新的', SLOW);
  await speech.getByText('其他 1 个配音候选').click();
  await take(1).getByRole('button', { name: '选用配音候选 1' }).click();
  await expect(take(1)).toContainText('已选用');

  await page.getByLabel('台词原文').fill('你来了！');
  await save(page);
  await expect(take(1)).toContainText('可能过期：台词改了');
  await expect(page.getByText('镜头 1 有 1 句台词的配音可能过期')).toBeVisible();
  await take(1).getByRole('button', { name: '改动不影响，继续用' }).click();
  await expect(take(1)).toContainText('admin 确认不影响');
  await generate(page, 1);
});

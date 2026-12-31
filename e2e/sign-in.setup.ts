import { expect, type Page, test } from '@playwright/test';
import { SAND_AI_KEY } from './sand-ai.ts';
import { MAIN, OPEN, STUDIOS } from './studios.ts';
import { signInWithPassword } from './support.ts';

/**
 * 在“模型”页接入 Sand.ai：先填错密钥，看得懂原因，再换成对的，看到余额。每种视频供应商只能有一个，
 * 所以放在这里做，主要那一套里的用例共用；别的用例不能改它的密钥。
 */
async function addSandAi(page: Page) {
  await page.getByRole('link', { name: '模型', exact: true }).click();
  await page.getByRole('link', { name: /^视频/ }).click();
  const card = page.getByRole('region', { name: '视频候选' });
  await expect(card).toContainText('现在是模拟的');
  await card.getByRole('link', { name: '添加视频供应商' }).click();
  await page.getByRole('link', { name: 'Sand.ai（MAGI-2、MAGI-2.5 视频）' }).click();
  await expect(
    page.getByRole('heading', { name: '添加供应商：Sand.ai（MAGI-2、MAGI-2.5 视频）' }),
  ).toBeVisible();
  await expect(page.getByText('会真的花钱', { exact: false }).first()).toBeVisible();
  await expect(page.getByLabel('接口地址')).toHaveCount(0);
  await expect(page.getByLabel('名称')).toHaveValue('Sand.ai');
  await page.getByLabel('密钥').fill('sk-sand-wrong-0bad');
  await page.getByRole('button', { name: '保存', exact: true }).click();

  const panel = page.getByRole('region', { name: 'Sand.ai', exact: true });
  await expect(panel).toContainText('测试只查一次账户余额，不花钱');
  await panel.getByRole('button', { name: '测试连接' }).click();
  await expect(panel.getByText('密钥无效或已经停用')).toBeVisible();
  await panel.getByRole('button', { name: '更换' }).click();
  await expect(panel).toContainText('请只换同一个账户的密钥');
  await panel.getByLabel('新密钥').fill(SAND_AI_KEY);
  await expect(panel.getByRole('button', { name: '测试连接' })).toBeDisabled();
  await panel.getByRole('button', { name: '保存' }).click();
  await expect(panel.locator('.saved-key')).toContainText('尾号 7f3a');
  // 上一把密钥的结果不能留着。
  await expect(panel).not.toContainText('密钥无效');
  await panel.getByRole('button', { name: '测试连接' }).click();
  await expect(panel.getByRole('status').filter({ hasText: '账户余额' })).toContainText(
    '110.50 元',
  );
  await expect(panel.getByRole('row', { name: /MAGI-2 / })).toContainText('每秒 0.3 元');
  await expect(panel.getByRole('row', { name: /MAGI-2\.5 / })).toContainText(
    '白模每秒另收 0.18 元',
  );
  expect(await page.content()).not.toContain(SAND_AI_KEY);
  // 已经加过，不能再加一个，直接用已有的。
  await page.getByRole('link', { name: '添加供应商' }).click();
  await expect(page.getByRole('link', { name: 'Sand.ai', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sand.ai（MAGI-2、MAGI-2.5 视频）' })).toHaveCount(0);
}

for (const { name, url, session } of STUDIOS.filter((studio) => studio !== OPEN)) {
  test.describe(name, () => {
    test.use({ baseURL: url });
    test('管理员登录一次，会话给其他用例共用', async ({ page }) => {
      await signInWithPassword(page);
      if (name === MAIN.name) await addSandAi(page);
      await page.context().storageState({ path: session });
    });
  });
}

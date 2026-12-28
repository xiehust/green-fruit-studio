import { test } from '@playwright/test';
import { ADMIN_SESSION } from '../playwright.config.ts';
import { signInWithPassword } from './support.ts';

test('管理员登录一次，会话给其他用例共用', async ({ page }) => {
  await signInWithPassword(page);
  await page.context().storageState({ path: ADMIN_SESSION });
});

import { test } from '@playwright/test';
import { STUDIOS } from './studios.ts';
import { signInWithPassword } from './support.ts';

for (const { name, url, session } of STUDIOS) {
  test.describe(name, () => {
    test.use({ baseURL: url });
    test('管理员登录一次，会话给其他用例共用', async ({ page }) => {
      await signInWithPassword(page);
      await page.context().storageState({ path: session });
    });
  });
}

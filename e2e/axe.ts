/// <reference lib="dom" />
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

/** 按 WCAG 2.2 AA 检查现在看到的整个页面。popup：有弹出层开着。 */
export async function checkAccessibility(page: Page, what: string, { popup = false } = {}) {
  // 弹出层淡入完成之前，算出的对比度不对。
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter(({ effect }) => effect?.getTiming().iterations !== Number.POSITIVE_INFINITY)
        .map(({ finished }) => finished.catch(() => {})),
    ),
  );
  const { violations } = await new AxeBuilder({ page })
    // 弹出层挂在页面末尾，不在任何地标里。这条只是建议，不属于 WCAG。
    .disableRules(popup ? ['region'] : [])
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze();
  const found = violations.map(({ id, nodes }) => ({
    id,
    nodes: nodes.map((node) => `${node.html}\n${node.failureSummary}`),
  }));
  // 一次列出全部问题，不停在第一个。
  expect.soft(found, what).toEqual([]);
}

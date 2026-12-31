/// <reference lib="dom" />
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

export type Theme = 'dark' | 'light';
export const THEMES: Theme[] = ['dark', 'light'];
export const theme = (page: Page): Promise<Theme> =>
  page.evaluate(() => (document.documentElement.dataset.theme ?? 'dark') as Theme);

/** 按 WCAG 2.2 AA 检查现在看到的整个页面，颜色要正好是 color。 */
export const checkAccessibility =
  (color: Theme) =>
  async (page: Page, what: string, { popup = false } = {}) => {
    expect(await theme(page)).toBe(color);
    // 付费按钮刚出现时要过一会儿才能点，样子会从灰变成橙色，等它变好。
    await page.waitForFunction(() =>
      [...document.querySelectorAll('.button.paid[aria-disabled="true"]:not(:focus)')].every(
        (button) => !button.checkVisibility({ visibilityProperty: true }),
      ),
    );
    // 检查要好几秒，这时通知可能正好到时间淡出，会查到一半透明的字。减少动画之后，它一下就不见了。
    await page.emulateMedia({ reducedMotion: 'reduce' });
    // 弹出层淡入完成之前，算出的对比度不对。
    await page.evaluate(() =>
      Promise.all(
        document
          .getAnimations()
          .filter(({ effect }) => effect?.getTiming().iterations !== Number.POSITIVE_INFINITY)
          // 收起来的 details 里面的，浏览器不再往下算，会一直等不到。
          .filter(({ effect }) => (effect as KeyframeEffect).target?.checkVisibility() ?? true)
          .map(({ finished }) => finished.catch(() => {})),
      ),
    );
    const { violations } = await new AxeBuilder({ page })
      // 弹出层挂在页面末尾，不在任何地标里。这条只是建议，不属于 WCAG。
      .disableRules(popup ? ['region'] : [])
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
      .analyze();
    await page.emulateMedia({ reducedMotion: null });
    const found = violations.map(({ id, nodes }) => ({
      id,
      nodes: nodes.map((node) => `${node.html}\n${node.failureSummary}`),
    }));
    // 一次列出全部问题，不停在第一个。
    expect.soft(found, what).toEqual([]);
  };

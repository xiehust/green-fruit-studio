import { type ComponentProps, createElement as h, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { PriceHold } from '../src/PriceHold.tsx';
import { Button } from '../src/ui/Button.tsx';

const button = (props: ComponentProps<typeof Button>) => h(Button, props);
const hold = (props: ComponentProps<typeof PriceHold>) => h(PriceHold, props);
const paid = button({ variant: 'paid', children: '花 1.50 元' });
const offer = {
  ...{ text: '1.50 元', items: ['镜头 1'], isReal: true },
  ...{ isPicked: false, choice: '', facts: {} },
};
const render = (node: ReactNode) => renderToString(node);

describe('付费按钮用错了', () => {
  test('外面没有 PriceHold 时直接报错，不会悄悄没有保护', () => {
    expect(() => render(paid)).toThrow('PriceHold');
    expect(() => render(button({ children: '保存' }))).not.toThrow();
  });

  test('放在 PriceHold 里面，说明的位置和保护都自动有了', () => {
    const html = render(hold({ offer, children: paid }));
    expect(html).toContain('class="price-hold"');
    // 刚出现时还不能点。
    expect(html).toContain('aria-disabled="true"');
  });

  test('页面自己滚动都用 scrollByPage，滚过来的付费按钮才会先等一下', () => {
    const sources = import.meta.glob<string>('../src/**/*.{ts,tsx}', {
      query: '?raw',
      import: 'default',
      eager: true,
    });
    const direct = Object.entries(sources)
      .filter(([, source]) => source.includes('.scrollIntoView('))
      .map(([file]) => file);
    expect(direct).toEqual(['../src/ui/movement.ts']);
  });
});

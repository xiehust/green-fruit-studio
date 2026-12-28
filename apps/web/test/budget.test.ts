import { expect, test } from 'vitest';
import { budgetToInput, parseBudget } from '../src/budget.ts';

test.each([
  ['', null],
  ['0', 0],
  ['375', 37_500],
  ['375.5', 37_550],
  ['1.05', 105],
  ['1.15', 115],
  ['21474836.47', 2_147_483_647],
])('%j 元换算成 %j 分', (yuan, cents) => {
  expect(parseBudget(yuan)).toEqual({ cents });
});

test.each(['-1', '1.005', '1e3', '一百', '1,000', '21474836.48'])('%j 不是有效金额', (yuan) => {
  expect(parseBudget(yuan)).toHaveProperty('problem');
});

test.each([null, 0, 5, 105, 37_500, 37_550])('%j 分填进输入框后能原样读回', (cents) => {
  expect(parseBudget(budgetToInput(cents))).toEqual({ cents });
});

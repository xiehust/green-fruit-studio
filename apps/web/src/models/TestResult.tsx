import {
  type ConnectionTest,
  FORMAT_LEVEL_LABELS,
  TEST_STEPS,
  type TestStep,
  type TextModelSettings,
} from '@green-fruit/shared';
import { Check, Minus, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { scrollByPage } from '../ui/movement.ts';
import { ProgressBar } from '../ui/Progress.tsx';
import { ago } from './describe.ts';

const STEP_LABELS: Record<TestStep, string> = {
  connect: '连上供应商',
  auth: '身份和权限',
  model: '模型名',
  format: '按格式回答',
};
const LOOKS = {
  ok: { icon: Check, text: '正常' },
  bad: { icon: X, text: '有问题' },
  unknown: { icon: Minus, text: '没测到' },
};

/** 没有用量，不一定是没花钱。 */
function describeNoUsage({ problem, steps }: ConnectionTest): string {
  if (problem === 'interrupted' || problem === 'timeout') return '不清楚';
  return steps.model === 'ok' ? '供应商没有给' : '没有用掉';
}

/**
 * 一次测试连接的结果，一步步说明。正在测试时显示进行中。
 * 说明文字始终是同一个元素，只换里面的字，读屏软件才会念出来，所以没有结果时也留着它。
 */
export function TestResult({
  provider,
  model,
  testing,
  now,
}: {
  /** 供应商的名称。 */
  provider: string;
  model: TextModelSettings | null;
  testing: boolean;
  now: number;
}) {
  const test = testing ? null : (model?.lastTest ?? null);
  const isIdle = !testing && !test;
  // 按钮可能在下面的模型列表里，开始测试时滚到结果这里；刚打开页面时不滚。
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (testing) scrollByPage(box.current, { block: 'nearest' });
  }, [testing]);
  return (
    <section
      ref={box}
      className={isIdle ? 'visually-hidden' : 'test-result'}
      aria-label={isIdle ? undefined : `${provider} 的测试结果`}
    >
      <p role="status" className={test && !test.ok ? 'test-problem' : undefined}>
        {testing && `正在用 ${model?.name ?? '模型'} 测试，一般几秒，第一次用可能要一两分钟…`}
        {test?.message.replace(/。?$/, '。')}
      </p>
      {testing && <ProgressBar label="正在测试连接" value={null} />}
      {test && model && <Details model={model} test={test} now={now} />}
    </section>
  );
}

function Details({
  model,
  test,
  now,
}: {
  model: TextModelSettings;
  test: ConnectionTest;
  now: number;
}) {
  const { usage } = test;
  const facts = [
    ['模型', model.name],
    ...(test.formatLevel ? [['格式约束', FORMAT_LEVEL_LABELS[test.formatLevel]]] : []),
    [
      '用量',
      usage ? `输入 ${usage.inputTokens}、输出 ${usage.outputTokens} token` : describeNoUsage(test),
    ],
    ['耗时', test.durationMs < 100 ? '不到 0.1 秒' : `${(test.durationMs / 1000).toFixed(1)} 秒`],
    ['时间', ago(test.testedAt, now)],
  ];
  return (
    <>
      <ol className="test-steps">
        {TEST_STEPS.map((step) => {
          const { icon: Icon, text } = LOOKS[test.steps[step]];
          return (
            <li key={step} className={test.steps[step]}>
              <span className="test-mark">
                <Icon size={13} strokeWidth={2.6} aria-hidden />
              </span>
              <span>
                {STEP_LABELS[step]}
                <span className="test-state">{text}</span>
              </span>
            </li>
          );
        })}
      </ol>
      <dl className="test-facts">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

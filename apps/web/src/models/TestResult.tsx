import {
  type ConnectionTest,
  FORMAT_LEVEL_LABELS,
  TEST_STEPS,
  type TestStep,
  type TextModelSettings,
} from '@green-fruit/shared';
import { Check, Minus, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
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

/** 一次测试连接的结果，一步步说明。正在测试时显示进行中。 */
export function TestResult({
  model,
  testing,
  now,
}: {
  model: TextModelSettings;
  testing: boolean;
  now: number;
}) {
  const test = model.lastTest;
  // 按钮可能在下面的模型列表里，开始测试时滚到结果这里；刚打开页面时不滚。
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (testing) box.current?.scrollIntoView({ block: 'nearest' });
  }, [testing]);
  if (testing) {
    return (
      <section ref={box} className="test-result" aria-label="测试结果">
        <p role="status">
          正在用 <strong>{model.name}</strong> 测试，一般几秒，第一次用可能要一两分钟…
        </p>
        <ProgressBar label="正在测试连接" value={null} />
      </section>
    );
  }
  if (!test) return null;
  const { usage } = test;
  const facts = [
    ...(test.formatLevel ? [['格式约束', FORMAT_LEVEL_LABELS[test.formatLevel]]] : []),
    [
      '用量',
      usage ? `输入 ${usage.inputTokens}、输出 ${usage.outputTokens} token` : describeNoUsage(test),
    ],
    ['耗时', test.durationMs < 100 ? '不到 0.1 秒' : `${(test.durationMs / 1000).toFixed(1)} 秒`],
  ];
  return (
    <section className="test-result" aria-label="测试结果">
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
      <p role="status" className={test.ok ? undefined : 'test-problem'}>
        {test.message}
        {test.message.endsWith('。') ? '' : '。'}
      </p>
      <dl className="test-facts">
        <div>
          <dt>模型</dt>
          <dd>{model.name}</dd>
        </div>
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
        <div>
          <dt>时间</dt>
          <dd>{ago(test.testedAt, now)}</dd>
        </div>
      </dl>
    </section>
  );
}

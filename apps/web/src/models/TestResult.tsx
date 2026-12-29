import {
  FORMAT_LEVEL_LABELS,
  TEST_STEPS,
  type TestStep,
  type TextModelSettings,
} from '@green-fruit/shared';
import { Check, Minus, X } from 'lucide-react';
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
  if (testing) {
    return (
      <section className="test-result" aria-label="测试结果">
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
    ['用量', usage ? `输入 ${usage.inputTokens}、输出 ${usage.outputTokens} token` : '没有'],
    ['耗时', `${(test.durationMs / 1000).toFixed(1)} 秒`],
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

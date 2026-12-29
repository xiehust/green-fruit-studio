import { SCENARIO_LABELS, type Scenario } from '@green-fruit/shared';
import { Select } from './ui/Select.tsx';

/** 选择让模拟模型演示哪种情况。只有模拟模型才有。 */
export function ScenarioSelect({
  options,
  value,
  onChange,
}: {
  options: readonly Scenario[];
  value: Scenario;
  onChange: (scenario: Scenario) => void;
}) {
  return (
    <Select
      label="模拟哪种情况"
      className="inline"
      value={value}
      options={options.map((scenario) => ({ value: scenario, label: SCENARIO_LABELS[scenario] }))}
      onChange={onChange}
    />
  );
}

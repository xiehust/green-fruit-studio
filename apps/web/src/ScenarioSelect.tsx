import { SCENARIO_LABELS, type Scenario } from '@green-fruit/shared';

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
    <label className="inline">
      模拟哪种情况
      <select value={value} onChange={(event) => onChange(event.target.value as Scenario)}>
        {options.map((scenario) => (
          <option key={scenario} value={scenario}>
            {SCENARIO_LABELS[scenario]}
          </option>
        ))}
      </select>
    </label>
  );
}

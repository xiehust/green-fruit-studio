import {
  STYLE_DESCRIPTION_MAX_LENGTH,
  STYLE_TYPE_LABELS,
  STYLE_TYPES,
  type StyleType,
  WORK_NAME_MAX_LENGTH,
} from '@green-fruit/shared';
import { formatBudget, parseBudget } from './budget.ts';
import { useSession } from './session.tsx';

/** 表单里的内容。预算保留用户输入的原文，提交时再换算成分。 */
export interface WorkForm {
  name: string;
  styleType: StyleType;
  styleDescription: string;
  budgetYuan: string;
}

/** 新建和修改共用的字段。画幅只在新建时选择，不在这里。 */
export function WorkFields({
  form,
  onChange,
}: {
  form: WorkForm;
  onChange: (form: WorkForm) => void;
}) {
  const isAdmin = useSession().user.role === 'admin';
  const set = (change: Partial<WorkForm>) => onChange({ ...form, ...change });
  const budget = parseBudget(form.budgetYuan);

  return (
    <>
      <label>
        名称
        <input
          value={form.name}
          onChange={(event) => set({ name: event.target.value })}
          maxLength={WORK_NAME_MAX_LENGTH}
          required
        />
      </label>
      <fieldset>
        <legend>画风类型</legend>
        {STYLE_TYPES.map((type) => (
          <label key={type} className="choice">
            <input
              type="radio"
              name="styleType"
              checked={form.styleType === type}
              onChange={() => set({ styleType: type })}
            />
            {STYLE_TYPE_LABELS[type]}
          </label>
        ))}
        {form.styleType === 'realistic' && (
          <p className="muted">真人风格只支持虚构人物，不能使用真实演员的肖像。</p>
        )}
      </fieldset>
      <label>
        画风描述
        <textarea
          value={form.styleDescription}
          onChange={(event) => set({ styleDescription: event.target.value })}
          maxLength={STYLE_DESCRIPTION_MAX_LENGTH}
          rows={5}
          placeholder="例如：线条干净，色彩明亮，日系校园氛围"
        />
      </label>
      {isAdmin ? (
        <label>
          预算上限（元，可以暂不设置，但设置后才能生成配音和视频）
          <input
            value={form.budgetYuan}
            onChange={(event) => set({ budgetYuan: event.target.value })}
            inputMode="decimal"
          />
        </label>
      ) : (
        <p className="muted">
          预算上限：{'cents' in budget ? formatBudget(budget.cents) : ''}。只有管理员可以修改。
        </p>
      )}
    </>
  );
}

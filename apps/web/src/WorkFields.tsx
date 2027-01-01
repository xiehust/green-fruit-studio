import {
  STYLE_DESCRIPTION_MAX_LENGTH,
  STYLE_TYPE_LABELS,
  STYLE_TYPES,
  type StyleType,
  styleReminder,
  WORK_NAME_MAX_LENGTH,
} from '@green-fruit/shared';
import { formatBudget, parseBudget } from './budget.ts';
import { useSession } from './session.tsx';
import { Segmented, TextArea, TextField } from './ui/Field.tsx';

const STYLE_HINTS: Record<StyleType, string> = {
  anime: '二维的，像手绘。',
  anime_3d: '三维建模的角色、材质和布光，像动画电影。',
  realistic: '真人风格只支持虚构人物，不能使用真实演员的肖像。',
};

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
      <TextField
        label="名称"
        value={form.name}
        onChange={(name) => set({ name })}
        maxLength={WORK_NAME_MAX_LENGTH}
        required
      />
      <Segmented
        label="画风类型"
        value={form.styleType}
        options={STYLE_TYPES.map((type) => ({ value: type, label: STYLE_TYPE_LABELS[type] }))}
        onChange={(styleType) => set({ styleType })}
        hint={styleReminder(form.styleType, form.styleDescription) || STYLE_HINTS[form.styleType]}
      />
      <TextArea
        label="画风描述"
        value={form.styleDescription}
        onChange={(styleDescription) => set({ styleDescription })}
        maxLength={STYLE_DESCRIPTION_MAX_LENGTH}
        rows={5}
        placeholder="例如：线条干净，色彩明亮，日系校园氛围"
      />
      {isAdmin ? (
        <TextField
          label="预算上限（元，可以暂不设置，但设置后才能出图、配音和生成视频）"
          value={form.budgetYuan}
          onChange={(budgetYuan) => set({ budgetYuan })}
          inputMode="decimal"
        />
      ) : (
        <p className="muted">
          预算上限：{'cents' in budget ? formatBudget(budget.cents) : ''}。只有管理员可以修改。
        </p>
      )}
    </>
  );
}

import type { TextModelQuote } from '@green-fruit/shared';
import { Link } from 'react-router';
import { Notice } from '../ui/Notice.tsx';
import { MODEL_SETTINGS_PATH } from './links.ts';

/** 没有设置文字模型，或者设置了但用不了时的说明。都正常时不显示。 */
export function ModelNotice({ model }: { model: TextModelQuote }) {
  const link = MODEL_SETTINGS_PATH && (
    <p>
      <Link to={MODEL_SETTINGS_PATH}>去设置文字模型</Link>
    </p>
  );
  if (model.problem) {
    return (
      <Notice tone="warning">
        <p>
          选好的模型“{model.modelLabel}”现在用不了：{model.problem}
        </p>
        {link}
      </Notice>
    );
  }
  if (!model.simulated) return null;
  return (
    <Notice tone="info">
      <p>
        还没有设置文字模型，现在用的是<strong>模拟的</strong>
        ：只按格式拆，不理解剧情，动作直接用原文，也不认道具。适合先走通流程，不花钱。
      </p>
      {link}
    </Notice>
  );
}

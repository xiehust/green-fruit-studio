import type { ScriptEpisodeSummary, TextModelQuote } from '@green-fruit/shared';
import { Link } from 'react-router';
import { useSession } from '../session.tsx';
import { Notice } from '../ui/Notice.tsx';
import { modelSettingsPath } from './links.ts';
import { describeEstimate } from './split-job.ts';

function useModelSettings(workId: string) {
  const { user } = useSession();
  return modelSettingsPath(workId, user.role === 'admin');
}

/** 没有设置文字模型，或者设置了但用不了时的说明。都正常时不显示。 */
export function ModelNotice({ model, workId }: { model: TextModelQuote; workId: string }) {
  const settings = useModelSettings(workId);
  const link = settings && (
    <p>
      <Link to={settings}>去设置文字模型</Link>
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

/** 开始拆的按钮旁边：用哪个模型、大约和最多要花多少。没有填单价时，可以去填。 */
export function SplitCost({
  model,
  workId,
  episodes,
}: {
  model: TextModelQuote;
  workId: string;
  episodes: readonly Pick<ScriptEpisodeSummary, 'estimatedCents' | 'maxCents'>[];
}) {
  const settings = useModelSettings(workId);
  return (
    <span className="muted script-cost">
      用 {model.modelLabel}，{describeEstimate(model, episodes)}
      {!model.simulated && !model.priced && settings && (
        <>
          。<Link to={settings}>去填单价</Link>
        </>
      )}
    </span>
  );
}

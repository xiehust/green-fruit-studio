import type { ScriptEpisodeSummary, TextModelQuote } from '@green-fruit/shared';
import { Link } from 'react-router';
import { AgentCanSplit } from '../agent/AgentSetup.tsx';
import { modelSettingsPath, scriptPath } from '../links.ts';
import { useSession } from '../session.tsx';
import { Notice } from '../ui/Notice.tsx';
import { describeEstimate } from './split-job.ts';

/** 设置好之后要回到哪部作品的哪一集。 */
export interface ReturnTo {
  workId: string;
  scriptEpisodeId?: string | undefined;
}

/** 只有管理员能设置，别人看不到链接。 */
function useModelSettings({ workId, scriptEpisodeId }: ReturnTo) {
  const { user } = useSession();
  return user.role === 'admin'
    ? modelSettingsPath('text', scriptPath(workId, scriptEpisodeId))
    : null;
}

/** 没有设置语言模型，或者设置了但用不了时的说明。都正常时不显示。 */
export function ModelNotice({
  model,
  agentCanDo = true,
  ...from
}: {
  model: TextModelQuote;
  /** 这件事 agent 也能做。换剧本时只拆几段的，它还不能。 */
  agentCanDo?: boolean;
} & ReturnTo) {
  const settings = useModelSettings(from);
  const link = settings && (
    <p>
      <Link to={settings}>去设置语言模型</Link>
    </p>
  );
  const agent = agentCanDo && <AgentCanSplit say="把我正在看的这一集剧本拆成镜头" />;
  if (model.problem) {
    return (
      <Notice tone="warning">
        <p>
          选好的模型“{model.modelLabel}”现在用不了：{model.problem}
        </p>
        {link}
        {agent}
      </Notice>
    );
  }
  if (!model.simulated) return null;
  return (
    <Notice tone="info">
      <p>
        还没有设置语言模型，现在用的是<strong>模拟的</strong>
        ：只按格式拆，不理解剧情，动作直接用原文，也不认道具。适合先走通流程，不花钱。
      </p>
      {agent}
      {link}
    </Notice>
  );
}

/** 开始拆的按钮旁边：用哪个模型、大约和最多要花多少。没有填单价时，可以去填。 */
export function SplitCost({
  model,
  episodes,
  ...from
}: {
  model: TextModelQuote;
  episodes: readonly Pick<ScriptEpisodeSummary, 'estimatedCents' | 'maxCents'>[];
} & ReturnTo) {
  const settings = useModelSettings(from);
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

import type { Protocol } from '@green-fruit/shared';

/** 两个音乐模型的权重都限制了商用，填地址的地方要看得到。 */
const LICENSES: Partial<Record<Protocol, { text: string; link: string; url: string }>> = {
  self_hosted_yue2: {
    text: 'YuE2 的模型限非商用，只有个人创作者例外：自己做的歌可以发布，也可以卖。公司要用，得另外向作者取得授权。',
    link: '看它的许可',
    url: 'https://github.com/multimodal-art-projection/YuE/blob/main/MODEL_LICENSE',
  },
  self_hosted_stable_audio: {
    text: 'Stable Audio 3 不拿来赚钱的随便用；要商用，先到 Stability AI 登记。年收入超过 100 万美元的，要另外取得授权。',
    link: '去登记、看许可',
    url: 'https://stability.ai/community-license',
  },
};

export function MusicLicense({ protocol }: { protocol: Protocol }) {
  const license = LICENSES[protocol];
  if (!license) return null;
  return (
    <p>
      {license.text}
      <a href={license.url} target="_blank" rel="noreferrer">
        {license.link}
      </a>
      。
    </p>
  );
}

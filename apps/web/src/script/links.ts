/** 剧本页的地址。episode 是剧本里那一集自己的编号，不写时打开最近导入的那份里第一个没确认的。 */
export const scriptPath = (workId: string, scriptEpisodeId?: string | null) =>
  `/works/${workId}/script${scriptEpisodeId ? `?episode=${scriptEpisodeId}` : ''}`;

/** 构建时看有没有“模型”页。它在另一个分支里，合并之前不显示链接，合并之后自动出现。 */
const HAS_MODELS_PAGE = Object.keys(import.meta.glob('../pages/ModelsPage.tsx')).length > 0;

/** 去设置文字模型，设置好之后能回到这部作品的剧本。只有管理员能打开。 */
export const modelSettingsPath = (workId: string, isAdmin: boolean): string | null =>
  HAS_MODELS_PAGE && isAdmin ? `/models?from=/works/${workId}/script` : null;

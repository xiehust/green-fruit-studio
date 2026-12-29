/** 剧本页的地址。episode 是剧本里那一集自己的编号，不写时打开最近导入的那份里第一个没确认的。 */
export const scriptPath = (workId: string, scriptEpisodeId?: string | null) =>
  `/works/${workId}/script${scriptEpisodeId ? `?episode=${scriptEpisodeId}` : ''}`;

/** 去设置文字模型，设置好之后能回到剧本的这一集。只有管理员能打开。 */
export const modelSettingsPath = (workId: string, scriptEpisodeId?: string | null) =>
  `/models?from=${scriptPath(workId, scriptEpisodeId)}`;

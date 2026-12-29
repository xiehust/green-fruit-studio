/** 剧本页的地址。episode 是剧本里那一集自己的编号，不写时打开最近导入的那份里第一个没确认的。 */
export const scriptPath = (workId: string, scriptEpisodeId?: string | null) =>
  `/works/${workId}/script${scriptEpisodeId ? `?episode=${scriptEpisodeId}` : ''}`;

/** 设置文字模型的页面。做好之后填上地址，剧本页和导入对话框就会显示链接。 */
export const MODEL_SETTINGS_PATH: string | null = null;

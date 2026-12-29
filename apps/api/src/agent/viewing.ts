/** 主人正在看哪里。只在 agent 问的时候给，不存进数据库。 */
export interface Viewing {
  path: string;
  workId: string | null;
  episodeId: string | null;
  shotId: string | null;
  /** 镜头页打开的是哪个标签。 */
  tab: 'content' | 'generate' | 'records' | null;
  at: string;
}

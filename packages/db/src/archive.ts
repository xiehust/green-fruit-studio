/**
 * 归档之后照样能写的表，以及为什么。别的属于作品的表都不能写，或者只能写一部分，见迁移 0032 的 guard_work。新加
 * 的表要在自己的迁移里调用它，照样要写的还要写进这里，由 archive.test.ts 检查。
 */
export const WRITABLE_WHEN_ARCHIVED: Readonly<Record<string, string>> = {
  character_names: '由触发器跟着 characters 变，那边已经拦住',
  media_files: '收回的结果要存成文件；上传的在引用它的那张表拦住，一起撤销',
  job_events: '任务收回、取消和结清时的记录',
  job_files: '收回的结果',
  job_answers: '拆剧本的回答，已经付过钱',
  received_results: '已经付过钱、还没有存好的结果',
  partial_breakdowns: '拆剧本的回答整理出来的，只由后台写一次',
  heard_voices: '后台比出来的每句台词实际几时说，随时能重新算',
  song_details: '后台从收回来的歌里写的时间、人声和伴奏',
  revoicings: '后台把几个人重说的接成的一条，随时能重新接',
  export_files: '正在做的导出要用的文件，做完就删',
  dismissed_reminders: '只是把首页的提醒收起',
  agent_activities: 'agent 做了什么，包括被拦下的',
};

/** 数据库拦住写入时的错误编号。 */
export const WORK_ARCHIVED = 'GF001';
export const WORK_DELETED = 'GF002';

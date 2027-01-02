/** 数据变了时，触发器往这个频道发通知，写法见迁移 0016。 */
export const CHANGES_CHANNEL = 'changes';

/** 没有触发器的表，以及为什么不用。新加的表要么有触发器，要么写在这里，由 changes.test.ts 检查。 */
export const NOT_WATCHED: Readonly<Record<string, string>> = {
  sign_in_attempts: '登录限速用的，网页上看不到',
  character_names: '由触发器跟着 characters 变，那边已经发过',
  media_files: '网页上看到的文件都由别的表引用，放上去和换掉时由那张表发',
  export_files: '导出途中要用的文件，做完就删，网页上看不到',
  simulated_requests: '模拟供应商自己的记录',
  vendor_assets: '上传给供应商的素材，只是缓存',
  deleted_costs: '和删掉作品在同一个事务里写，works 那边已经发过',
  song_cut_removed: '照歌切时去掉的镜头，撤销才用，song_spans 那边已经发过',
  files_to_remove: '还没有删完的文件，网页上看不到',
};

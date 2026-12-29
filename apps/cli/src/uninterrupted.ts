let running = 0;
export const isUninterrupted = () => running > 0;

/**
 * 做到一半停下会留下只换了一半的东西，所以这段时间按 Ctrl+C、关掉窗口都不停，做完再说。真的被强行结束或者断电，
 * 下一条命令会接着做完，见 finishPending。
 */
export async function uninterrupted<T>(action: () => Promise<T>): Promise<T> {
  const explain = () => console.log('正在换数据或程序，现在不能停，做完会自己结束');
  const ignore = () => {};
  process.on('SIGINT', explain);
  process.on('SIGTERM', explain);
  process.on('SIGHUP', ignore);
  // 窗口已经关了，输出没有地方去，也要接着做完。
  for (const stream of [process.stdout, process.stderr]) stream.on('error', ignore);
  running += 1;
  try {
    return await action();
  } finally {
    running -= 1;
    process.off('SIGINT', explain);
    process.off('SIGTERM', explain);
    process.off('SIGHUP', ignore);
  }
}

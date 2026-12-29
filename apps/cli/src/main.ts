/**
 * gfs 命令从这里进来。Codex 只等 MCP 服务一秒，晚了第一句话就用不上工具，所以 gfs mcp 单独走，不加载别的命令要用的
 * 数据库、备份之类的程序。
 */
if (process.argv[2] === 'mcp') {
  const { runMcp } = await import('./mcp.ts');
  await runMcp();
} else {
  await import('./commands.ts');
}

export {};

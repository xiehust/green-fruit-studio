/** 操作后没有读到最新内容时的提示，和 useLatest 配合使用。 */
export function RefreshProblem({
  problem,
  refresh,
}: {
  problem: string;
  refresh: () => Promise<void>;
}) {
  if (!problem) return null;
  return (
    <div className="notice error" role="alert">
      <p>没有读到最新内容，下面显示的可能不是最新的：{problem}</p>
      <button type="button" onClick={() => void refresh()}>
        重新读取
      </button>
    </div>
  );
}

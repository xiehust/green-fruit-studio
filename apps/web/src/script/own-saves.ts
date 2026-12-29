/**
 * 在这个标签页里做过的修改的保存编号。撤销只撤这些：别的窗口、别的人和 agent 随时会改同一份，按一下撤销不能把它们的
 * 改动撤掉。刷新之后还记得，关掉标签页就忘掉。
 */
const KEY = 'green-fruit-own-saves';
const KEEP_AT_MOST = 500;

const storage = globalThis.sessionStorage as Storage | undefined;

function read(): string[] {
  try {
    const saved: unknown = JSON.parse(storage?.getItem(KEY) ?? '[]');
    return Array.isArray(saved) ? saved.filter((one) => typeof one === 'string') : [];
  } catch {
    return [];
  }
}
let own = read();

export const isOwnSave = (saveId: string) => own.includes(saveId);
export function rememberSave(saveId: string) {
  own = [...own, saveId].slice(-KEEP_AT_MOST);
  try {
    storage?.setItem(KEY, JSON.stringify(own));
  } catch {
    // 存不下时，只是刷新之后不能撤销刷新之前的。
  }
}

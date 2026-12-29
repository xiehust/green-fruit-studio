import { ConfirmDialog } from '../ui/Dialog.tsx';

/** 占位：剧本页的分支合并时整个换成真的，参数不变。 */
export function ImportDialog({
  open,
  onClose,
  file,
}: {
  open: boolean;
  onClose(): void;
  /** 有值时导入到这部作品；没有时先新建作品。 */
  workId?: string;
  /** 从首页拖进来的文件。 */
  file?: File | null;
}) {
  return (
    <ConfirmDialog
      open={open}
      question={{
        title: '导入剧本',
        body: `导入的界面还没有合并进来。${file ? `收到的文件：${file.name}` : ''}`,
        confirm: '知道了',
      }}
      onAnswer={onClose}
    />
  );
}

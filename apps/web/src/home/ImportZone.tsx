import {
  ChevronRight,
  Clapperboard,
  FilePlus2,
  FileText,
  type LucideIcon,
  Upload,
  UsersRound,
} from 'lucide-react';
import { Button, ButtonLink } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';

/** 做一集的先后。只列现在做得到的。 */
const STEPS: { icon: LucideIcon; title: string; note: string }[] = [
  { icon: FileText, title: '拆剧本', note: '自动拆，你来改' },
  { icon: UsersRound, title: '定角色和地点', note: '你来确认' },
  { icon: Clapperboard, title: '逐个镜头生成', note: '先看报价' },
];

/** 导入剧本的大块区域：点一下打开对话框，也可以把文件拖进来。 */
export function ImportZone({ isOver, onImport }: { isOver: boolean; onImport: () => void }) {
  return (
    <section className={classes('import-zone', isOver && 'over')} aria-label="导入剧本">
      <span className="import-icon">
        <FileText size={28} strokeWidth={1.6} aria-hidden />
      </span>
      <div className="import-text">
        <h2>
          <button type="button" className="import-open" onClick={onImport}>
            {isOver ? '松开就导入' : '把剧本拖进来，或直接粘贴'}
          </button>
        </h2>
        <p>支持 Word、TXT、Markdown。自动拆成场和镜头，认出角色和地点，你确认之后才写进作品。</p>
      </div>
      <StepList />
    </section>
  );
}

function StepList() {
  return (
    <ol className="import-steps">
      {STEPS.map(({ icon: Icon, title, note }, index) => (
        <li key={title}>
          {index > 0 && <ChevronRight size={14} className="import-arrow" aria-hidden />}
          <span className="import-step-icon">
            <Icon size={17} aria-hidden />
          </span>
          <span>
            <strong>{title}</strong>
            <span className="muted">{note}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

/** 还没有作品时，整页只做一件事：导入第一份剧本。 */
export function FirstImport({
  isOver,
  onImport,
  onSample,
}: {
  isOver: boolean;
  onImport: () => void;
  onSample: () => void;
}) {
  return (
    <section className={classes('first-import', isOver && 'over')} aria-label="导入剧本">
      <span className="import-icon">
        <FileText size={36} strokeWidth={1.5} aria-hidden />
      </span>
      <h2>{isOver ? '松开就导入' : '从一份写好的剧本开始'}</h2>
      <p>
        把文件拖进来，或直接粘贴，支持 Word、TXT、Markdown。
        <br />
        自动拆成场和镜头，认出角色和地点，你确认之后才写进作品。
      </p>
      <div className="actions">
        <Button variant="primary" size="large" icon={Upload} onClick={onImport}>
          导入剧本
        </Button>
        <Button size="large" icon={FileText} onClick={onSample}>
          用示例剧本试试
        </Button>
        <ButtonLink to="/works/new" variant="quiet" size="large" icon={FilePlus2}>
          新建空白作品
        </ButtonLink>
      </div>
      <StepList />
    </section>
  );
}

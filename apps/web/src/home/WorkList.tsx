import {
  ASPECT_RATIO_LABELS,
  type AspectRatio,
  type HomeWork,
  STYLE_TYPE_LABELS,
  thumbnailUrl,
} from '@green-fruit/shared';
import {
  Archive,
  Clapperboard,
  Ellipsis,
  Layers,
  ListChecks,
  Music,
  Settings,
  SquareCheck,
  Upload,
} from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { musicPath, positionPath } from '../links.ts';
import { Badge } from '../ui/Badge.tsx';
import { Button, IconButton } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { Segmented } from '../ui/Field.tsx';
import { Menu, MenuItem, MenuLink } from '../ui/Menu.tsx';
import { Select } from '../ui/Select.tsx';
import { ArchivedLink, type Archiving, ArchivingNotice } from './archiving.tsx';
import { describeAmount, describePosition } from './words.ts';

type Ratio = 'all' | AspectRatio;
type Order = 'changed' | 'name';

const byName = new Intl.Collator('zh-CN', { numeric: true });

/** 正在选哪几部。没有在选时为 null。 */
type Chosen = ReadonlySet<string> | null;

/** 全部作品。接口已经按修改时间排好。 */
export function WorkList({
  works,
  archived,
  onImport,
  archiving,
}: {
  works: HomeWork[];
  /** 归档了几部。 */
  archived: number;
  onImport: (workId: string) => void;
  archiving: Archiving;
}) {
  const [ratio, setRatio] = useState<Ratio>('all');
  const [order, setOrder] = useState<Order>('changed');
  const [picked, setPicked] = useState<Chosen>(null);
  const chosen = works.filter((work) => ratio === 'all' || work.aspectRatio === ratio);
  const shown =
    order === 'name' ? chosen.toSorted((a, b) => byName.compare(a.name, b.name)) : chosen;
  // 换了筛选、别处归档了的，都不再算选中。
  const wanted = shown.filter(({ id }) => picked?.has(id));

  const archive = async (ids: readonly string[]) => {
    if (await archiving.archive(ids)) setPicked(null);
  };
  const toggle = (id: string) =>
    setPicked((now) => {
      const next = new Set(now);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <section className="group" aria-label="全部作品">
      <header className="works-header">
        <h2>全部作品</h2>
        <span className="muted">{shown.length}</span>
        <ArchivedLink count={archived} />
        <Segmented
          label="按画幅筛选"
          hideLabel
          value={ratio}
          options={[
            { value: 'all', label: '全部' },
            { value: '9:16', label: '竖屏' },
            { value: '16:9', label: '横屏' },
          ]}
          onChange={setRatio}
        />
        <Select
          label="排序"
          hideLabel
          value={order}
          options={[
            { value: 'changed', label: '最近修改' },
            { value: 'name', label: '名称' },
          ]}
          onChange={setOrder}
        />
        {!picked && (
          <Button icon={SquareCheck} onClick={() => setPicked(new Set())}>
            选几部归档
          </Button>
        )}
      </header>
      {/* 列表很长时，往下滚也一直看得见：不然归档了下面的，提示和“撤销”在屏幕外。 */}
      <div className="works-sticky">
        {picked && (
          <div className="works-picking" role="toolbar" aria-label="归档选中的作品">
            <span role="status">已选 {wanted.length} 部</span>
            <Button
              size="small"
              variant="quiet"
              disabled={wanted.length === shown.length}
              onClick={() => setPicked(new Set(shown.map(({ id }) => id)))}
            >
              全选
            </Button>
            <span className="works-picking-end">
              <Button size="small" onClick={() => setPicked(null)}>
                取消
              </Button>
              <Button
                size="small"
                variant="primary"
                icon={Archive}
                disabled={archiving.busy || wanted.length === 0}
                onClick={() => void archive(wanted.map(({ id }) => id))}
              >
                {wanted.length > 0 ? `归档 ${wanted.length} 部` : '归档'}
              </Button>
            </span>
          </div>
        )}
        <ArchivingNotice archiving={archiving} />
      </div>
      {shown.length === 0 ? (
        <p className="muted">没有{ratio === '9:16' ? '竖屏' : '横屏'}的作品。</p>
      ) : (
        <ul className="works">
          {shown.map((work) => (
            <WorkCard
              key={work.id}
              work={work}
              isPicked={picked ? picked.has(work.id) : null}
              onPick={() => toggle(work.id)}
              onImport={() => onImport(work.id)}
              onArchive={() => void archive([work.id])}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function WorkCard({
  work,
  isPicked,
  onPick,
  onImport,
  onArchive,
}: {
  work: HomeWork;
  /** 正在选的时候，选没选中。没有在选时为 null。 */
  isPicked: boolean | null;
  onPick: () => void;
  onImport: () => void;
  onArchive: () => void;
}) {
  const { id, name, coverId, position, spending } = work;
  const path = positionPath(id, position, work.kind);
  const real = describeAmount(spending.real);
  const simulated = describeAmount(spending.simulated);
  return (
    <li className={classes('work', isPicked === true && 'picked')}>
      <div className={classes('work-cover', !coverId && 'blank')}>
        {coverId ? (
          <img src={thumbnailUrl(coverId, 640)} alt="" loading="lazy" />
        ) : (
          <Clapperboard size={44} strokeWidth={1.2} aria-hidden />
        )}
        <div className="work-tags">
          <span>{ASPECT_RATIO_LABELS[work.aspectRatio]}</span>
          <span>{STYLE_TYPE_LABELS[work.styleType]}</span>
        </div>
        {isPicked !== null ? (
          <label className="work-name">
            <input type="checkbox" checked={isPicked} onChange={onPick} />
            {name}
          </label>
        ) : path ? (
          <Link to={path} className="work-name">
            {name}
          </Link>
        ) : (
          <button type="button" className="work-name" onClick={onImport}>
            {name}
          </button>
        )}
      </div>
      <Menu
        align="end"
        trigger={
          <IconButton icon={Ellipsis} size="small" label={`${name}：更多`} className="work-menu" />
        }
      >
        <MenuLink to={`/works/${id}`} icon={Settings}>
          作品设置
        </MenuLink>
        {work.kind === 'mv' ? (
          <MenuLink to={musicPath(id)} icon={Music}>
            歌
          </MenuLink>
        ) : (
          <MenuLink to={`/works/${id}/episodes`} icon={Layers}>
            集和镜头
          </MenuLink>
        )}
        <MenuLink to={`/works/${id}/jobs`} icon={ListChecks}>
          生成记录
        </MenuLink>
        {work.kind !== 'mv' && (
          <MenuItem icon={Upload} onSelect={onImport}>
            导入剧本
          </MenuItem>
        )}
        <MenuItem icon={Archive} onSelect={onArchive}>
          归档
        </MenuItem>
      </Menu>
      <div className="work-facts">
        <span>{describePosition(position, work.kind)}</span>
        <span className="muted">
          {[real, simulated && `${simulated}（模拟）`].filter(Boolean).join('，')}
        </span>
        {work.todos > 0 && (
          <div className="work-todos">
            <Badge tone="warn">{work.todos} 件要处理</Badge>
          </div>
        )}
      </div>
    </li>
  );
}

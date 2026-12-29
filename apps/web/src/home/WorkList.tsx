import {
  ASPECT_RATIO_LABELS,
  type AspectRatio,
  type HomeWork,
  mediaUrl,
  STYLE_TYPE_LABELS,
  spentCents,
} from '@green-fruit/shared';
import { Clapperboard, Ellipsis, Layers, ListChecks, Settings, Upload } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { positionPath } from '../links.ts';
import { formatYuan } from '../money.ts';
import { Badge } from '../ui/Badge.tsx';
import { IconButton } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { Segmented } from '../ui/Field.tsx';
import { Menu, MenuItem, MenuLink } from '../ui/Menu.tsx';
import { Select } from '../ui/Select.tsx';
import { describePosition } from './words.ts';

type Ratio = 'all' | AspectRatio;
type Order = 'changed' | 'name';

const byName = new Intl.Collator('zh-CN', { numeric: true });

/** 全部作品。接口已经按修改时间排好。 */
export function WorkList({
  works,
  onImport,
}: {
  works: HomeWork[];
  onImport: (workId: string) => void;
}) {
  const [ratio, setRatio] = useState<Ratio>('all');
  const [order, setOrder] = useState<Order>('changed');
  const chosen = works.filter((work) => ratio === 'all' || work.aspectRatio === ratio);
  const shown =
    order === 'name' ? chosen.toSorted((a, b) => byName.compare(a.name, b.name)) : chosen;
  return (
    <section className="group" aria-label="全部作品">
      <header className="works-header">
        <h2>全部作品</h2>
        <span className="muted">{shown.length}</span>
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
      </header>
      {shown.length === 0 ? (
        <p className="muted">没有{ratio === '9:16' ? '竖屏' : '横屏'}的作品。</p>
      ) : (
        <ul className="works">
          {shown.map((work) => (
            <WorkCard key={work.id} work={work} onImport={() => onImport(work.id)} />
          ))}
        </ul>
      )}
    </section>
  );
}

function WorkCard({ work, onImport }: { work: HomeWork; onImport: () => void }) {
  const { id, name, coverId, position, spending } = work;
  const path = positionPath(id, position);
  const real = spentCents(spending.real);
  const simulated = spentCents(spending.simulated);
  return (
    <li className="work">
      <div className={classes('work-cover', !coverId && 'blank')}>
        {coverId ? (
          <img src={mediaUrl(coverId)} alt="" loading="lazy" />
        ) : (
          <Clapperboard size={44} strokeWidth={1.2} aria-hidden />
        )}
        <div className="work-tags">
          <span>{ASPECT_RATIO_LABELS[work.aspectRatio]}</span>
          <span>{STYLE_TYPE_LABELS[work.styleType]}</span>
        </div>
        {path ? (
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
        <MenuLink to={`/works/${id}/episodes`} icon={Layers}>
          集和镜头
        </MenuLink>
        <MenuLink to={`/works/${id}/jobs`} icon={ListChecks}>
          生成记录
        </MenuLink>
        <MenuItem icon={Upload} onSelect={onImport}>
          导入剧本
        </MenuItem>
      </Menu>
      <div className="work-facts">
        <span>{describePosition(position)}</span>
        <span className="muted">
          {[real > 0 && formatYuan(real), simulated > 0 && `${formatYuan(simulated)}（模拟）`]
            .filter(Boolean)
            .join('，')}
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

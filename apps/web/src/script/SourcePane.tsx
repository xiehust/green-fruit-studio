import {
  type BreakdownContent,
  type BreakdownIssue,
  type BreakdownOperation,
  type ParagraphInfo,
  type ScriptSource,
  shotsOf,
} from '@green-fruit/shared';
import { Ellipsis, TriangleAlert } from 'lucide-react';
import {
  Fragment,
  type KeyboardEvent,
  memo,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { classes } from '../ui/classes.ts';
import { Menu, MenuItem } from '../ui/Menu.tsx';
import { markStyle, stripeStyle } from './marks.ts';
import { reveal, type Selection } from './selection.ts';

/** 左边的原文：每段用颜色对应镜头，没有镜头的标出来。还没有拆分稿时 content 为 null。 */
export function SourcePane({
  source,
  content,
  issues,
  selection,
  readOnly,
  onSelect,
  onRun,
  onMarkLine,
}: {
  source: ScriptSource;
  content: BreakdownContent | null;
  issues: readonly BreakdownIssue[];
  selection: Selection;
  readOnly: boolean;
  onSelect: (paragraph: number) => void;
  onRun: (operations: BreakdownOperation[]) => void;
  /** 从这一段里标出台词。 */
  onMarkLine: (paragraph: number, shotId: string) => void;
}) {
  const list = useRef<HTMLOListElement>(null);
  /** 键盘焦点和菜单所在的那一段。 */
  const [active, setActive] = useState(1);
  const placed = useMemo(() => {
    const map = new Map<number, number[]>();
    for (const [index, shot] of (content ? shotsOf(content) : []).entries()) {
      for (const number of shot.paragraphs) map.set(number, [...(map.get(number) ?? []), index]);
    }
    return map;
  }, [content]);
  const uncovered = useMemo(
    () =>
      new Set(issues.filter((one) => one.code === 'uncovered').flatMap((one) => one.paragraphs)),
    [issues],
  );
  const names = useMemo(() => [...new Set(issues.flatMap((issue) => issue.names))], [issues]);
  const shots = useMemo(() => (content ? shotsOf(content) : []), [content]);

  const [first] = selection.paragraphs;
  useEffect(() => {
    if (first === undefined || selection.from === 'source') return;
    setActive(first);
    reveal(list.current?.querySelector(`[data-paragraph="${first}"]`));
  }, [first, selection.from]);

  function onKeyDown(event: KeyboardEvent) {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step || !(event.target instanceof HTMLElement) || !event.target.dataset.focus) return;
    event.preventDefault();
    const next = Math.min(source.paragraphs.length, Math.max(1, active + step));
    setActive(next);
    list.current?.querySelector<HTMLElement>(`[data-focus="${next}"]`)?.focus();
  }

  const selected = shots.find((shot) => shot.id === selection.shotId);
  const selectedNumber = selected ? shots.indexOf(selected) + 1 : 0;
  const menuFor = (number: number) => {
    const info = source.infos[number - 1];
    if (!content || readOnly || (info?.kind !== 'dialogue' && info?.kind !== 'text')) return null;
    const isSkipped = content.skipped.includes(number);
    const isInside = selected?.paragraphs.includes(number) ?? false;
    const owner = isInside ? selected : shots[placed.get(number)?.[0] ?? -1];
    return (
      <Menu
        align="end"
        trigger={
          <button
            type="button"
            className="button quiet small icon-only source-menu"
            aria-label={`第 ${number} 段的更多操作`}
          >
            <Ellipsis size={15} aria-hidden />
          </button>
        }
      >
        {selected && !isInside && (
          <MenuItem
            onSelect={() =>
              onRun([{ type: 'place_paragraphs', paragraphs: [number], shotId: selected.id }])
            }
          >
            放进选中的镜头 {selectedNumber}
          </MenuItem>
        )}
        {owner && (
          <MenuItem
            onSelect={() =>
              onRun([{ type: 'unplace_paragraph', paragraph: number, shotId: owner.id }])
            }
          >
            从镜头 {shots.indexOf(owner) + 1} 里拿出来
          </MenuItem>
        )}
        {owner && (
          <MenuItem onSelect={() => onMarkLine(number, owner.id)}>标出里面的台词…</MenuItem>
        )}
        <MenuItem
          onSelect={() =>
            onRun([{ type: 'skip_paragraphs', paragraphs: [number], skipped: !isSkipped }])
          }
        >
          {isSkipped ? '恢复这一段' : '不要这一段'}
        </MenuItem>
      </Menu>
    );
  };

  return (
    <ol className="source" ref={list} onKeyDown={onKeyDown}>
      {source.paragraphs.map((text, index) => {
        const number = index + 1;
        const info = source.infos[index] as ParagraphInfo;
        return (
          <Paragraph
            // biome-ignore lint/suspicious/noArrayIndexKey: 原文不会变，段落的编号就是它的位置
            key={index}
            number={number}
            text={text}
            info={info}
            shots={placed.get(number)?.join(',') ?? ''}
            isFirst={isFirstOf(placed, number)}
            selected={selection.paragraphs.includes(number)}
            uncovered={uncovered.has(number)}
            skipped={content?.skipped.includes(number) ?? false}
            focusable={number === active}
            names={names}
            onSelect={(one) => {
              setActive(one);
              onSelect(one);
            }}
            menu={number === active ? menuFor(number) : null}
          />
        );
      })}
    </ol>
  );
}

/** 和上一段不是同一个镜头，才写镜头的编号。中间隔着标题时，标题不算。 */
function isFirstOf(placed: Map<number, number[]>, number: number): boolean {
  const own = placed.get(number)?.[0];
  if (own === undefined) return false;
  return !(placed.get(number - 1)?.includes(own) ?? false);
}

const Paragraph = memo(
  function Paragraph({
    number,
    text,
    info,
    shots,
    isFirst,
    selected,
    uncovered,
    skipped,
    focusable,
    names,
    onSelect,
    menu,
  }: {
    number: number;
    text: string;
    info: ParagraphInfo;
    /** 属于第几个镜头，从 0 开始，用逗号隔开。 */
    shots: string;
    isFirst: boolean;
    selected: boolean;
    uncovered: boolean;
    skipped: boolean;
    focusable: boolean;
    names: readonly string[];
    onSelect: (number: number) => void;
    menu: ReactNode;
  }) {
    if (info.kind !== 'dialogue' && info.kind !== 'text') {
      const isHeading = info.kind === 'heading' || info.kind === 'title';
      return (
        <li className={classes('source-note', isHeading && 'heading')} data-paragraph={number}>
          {text.trim()}
        </li>
      );
    }
    const indexes = shots === '' ? [] : shots.split(',').map(Number);
    const where = skipped
      ? '不要'
      : uncovered
        ? '没有镜头'
        : indexes.length > 0
          ? `镜头 ${indexes.map((index) => index + 1).join('、')}`
          : '';
    return (
      <li
        className={classes(
          'source-row',
          selected && 'selected',
          uncovered && 'uncovered',
          skipped && 'skipped',
        )}
        style={indexes.length > 0 ? stripeStyle(indexes) : undefined}
        data-paragraph={number}
      >
        <span className="source-number" aria-hidden="true">
          {uncovered ? <TriangleAlert size={14} /> : isFirst ? (indexes[0] ?? 0) + 1 : ''}
        </span>
        <button
          type="button"
          className="source-text"
          tabIndex={focusable ? 0 : -1}
          data-focus={number}
          aria-current={selected ? 'true' : undefined}
          onClick={() => onSelect(number)}
        >
          {where && <span className="visually-hidden">{where}：</span>}
          <Words text={text} info={info} names={names} />
          {skipped && <span className="source-skipped">不要</span>}
        </button>
        {menu}
      </li>
    );
  },
  // onSelect 每次都是新的，但做的事一样，不用因为它重画几百段。
  (before, after) =>
    (Object.keys(after) as (keyof typeof after)[]).every(
      (key) => key === 'onSelect' || before[key] === after[key],
    ),
);

/** 台词把说话的人写重一些；要主人确认的叫法画上线。 */
function Words({
  text,
  info,
  names,
}: {
  text: string;
  info: ParagraphInfo;
  names: readonly string[];
}) {
  const spans = [...info.speech, ...info.maybe].filter((span) => span.label !== '');
  if (spans.length === 0) return <Marked text={text.trim()} names={names} />;
  const parts: ReactNode[] = [];
  let from = 0;
  for (const span of spans.sort((one, other) => one.start - other.start)) {
    // “阿栀（心声）：”里名字写重，其余写淡。一行里有几个人时，每个人都这样。
    const lead = text.slice(from, span.start);
    const at = lead.lastIndexOf(span.label);
    parts.push(
      <Fragment key={span.start}>
        {at > 0 && <Marked text={lead.slice(0, at).trimStart()} names={names} />}
        {at >= 0 && (
          <strong>
            <Marked text={span.label} names={names} />
          </strong>
        )}
        <span className="source-label">{at >= 0 ? lead.slice(at + span.label.length) : lead}</span>
        <span className="source-speech">
          <Marked text={text.slice(span.start, span.end)} names={names} />
        </span>
      </Fragment>,
    );
    from = span.end;
  }
  return [
    ...parts,
    <span key="rest" className="source-label">
      {text.slice(from).trimEnd()}
    </span>,
  ];
}

function Marked({ text, names }: { text: string; names: readonly string[] }) {
  const parts: ReactNode[] = [];
  let from = 0;
  for (let index = 0; index < text.length; index += 1) {
    const name = names.find((one) => text.startsWith(one, index));
    if (!name) continue;
    parts.push(
      text.slice(from, index),
      <span key={index} className="source-name">
        {name}
      </span>,
    );
    from = index + name.length;
    index = from - 1;
  }
  return from === 0 ? text : [...parts, text.slice(from)];
}

/** 图例，写在原文下面。 */
export const SourceLegend = ({ hasUncovered }: { hasUncovered: boolean }) => (
  <p className="source-legend">
    <span>
      <i style={markStyle(1)} aria-hidden="true" />
      颜色对应右边的镜头
    </span>
    {hasUncovered && (
      <span>
        <TriangleAlert size={13} aria-hidden />
        没有对应镜头的原文
      </span>
    )}
  </p>
);

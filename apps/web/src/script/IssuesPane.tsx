import {
  type BreakdownContent,
  type BreakdownIssue,
  type BreakdownOperation,
  type IssueCode,
  type IssueItem,
  type IssueOption,
  OMIT_REASON_LABELS,
  OPERATIONS_MAX,
} from '@green-fruit/shared';
import {
  CircleAlert,
  CircleCheck,
  Clapperboard,
  type LucideIcon,
  MapPin,
  Mic,
  TextAlignStart,
  Timer,
  UserRound,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Badge } from '../ui/Badge.tsx';
import { Button } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { Menu, MenuItem } from '../ui/Menu.tsx';
import { reveal, type Selection } from './selection.ts';

/** 每种问题的图标，以及很多个收在一起时的说法。 */
const KINDS: Record<IssueCode, { icon: LucideIcon; many: string }> = {
  uncovered: { icon: TextAlignStart, many: '处原文没有镜头' },
  without_shot: { icon: TextAlignStart, many: '处说明不用拍' },
  missing_line: { icon: Mic, many: '处有字没有人念' },
  possible_line: { icon: Mic, many: '句可能是台词' },
  not_dialogue: { icon: Mic, many: '处说明不是台词' },
  aside_in_line: { icon: Mic, many: '句台词里有括号' },
  outside_quotes: { icon: Mic, many: '句台词念了引号外的字' },
  line_order: { icon: Mic, many: '句台词的先后和原文不同' },
  no_speaker: { icon: UserRound, many: '句台词不知道是谁说的' },
  speaker_differs: { icon: UserRound, many: '句台词的说话人和原文不同' },
  absent_in_action: { icon: UserRound, many: '个镜头写到了没出场的人' },
  shot_order: { icon: Clapperboard, many: '个镜头的先后和原文不同' },
  scene_spans_headings: { icon: MapPin, many: '场包括了原文的几场' },
  location_differs: { icon: MapPin, many: '场的地点和标题不同' },
  uneven_duration: { icon: Timer, many: '段不是整秒' },
  too_short: { icon: Timer, many: '段太短' },
  speaker_not_visible: { icon: UserRound, many: '句台词的说话人不在画面里' },
  speech_too_long: { icon: Mic, many: '个镜头的台词念不完' },
  unusual_duration: { icon: Timer, many: '个镜头的时长不常见' },
  over_limit: { icon: Timer, many: '个镜头太长' },
  left_in_action: { icon: Clapperboard, many: '个镜头的动作里可能还写着拿走的原文' },
  empty_shot: { icon: Clapperboard, many: '个镜头是空的' },
  empty_scene: { icon: Clapperboard, many: '场没有镜头' },
  no_shots: { icon: Clapperboard, many: '处没有镜头' },
  no_location: { icon: MapPin, many: '场没有写地点' },
  location_not_in_script: { icon: MapPin, many: '个地点原文里没有' },
  location_disabled: { icon: MapPin, many: '个地点已停用' },
  alias_unconfirmed: { icon: UserRound, many: '个叫法要确认' },
  maybe_same_person: { icon: UserRound, many: '对角色可能是同一个人' },
  maybe_alias: { icon: UserRound, many: '个叫法可能是同一个人' },
  name_not_in_script: { icon: UserRound, many: '个称呼原文里没有' },
  known_character: { icon: UserRound, many: '个角色作品里已经有' },
  known_conflict: { icon: UserRound, many: '个角色对上了两个人' },
  character_disabled: { icon: UserRound, many: '个角色已停用' },
  too_many_aliases: { icon: UserRound, many: '个角色的别名太多' },
};

/** 同一种超过这么多个时收起来。 */
const FOLD_OVER = 3;

export interface IssueHandlers {
  onSelect: (issue: BreakdownIssue) => void;
  onRun: (operations: BreakdownOperation[]) => void;
  /** 太多时分几次保存。 */
  onDismiss: (batches: BreakdownOperation[][]) => void;
  onEdit: (target: EditTarget) => void;
  characters: BreakdownContent['characters'];
}
type EditTarget = Extract<IssueOption, { edit: unknown }>['edit'];

/** 要主人看的问题：必须处理的在前，其余的不处理也能继续。 */
export function IssuesPane({
  issues,
  simulated,
  selection,
  handlers,
}: {
  issues: readonly BreakdownIssue[];
  /** 是模拟的模型拆的。 */
  simulated: boolean;
  selection: Selection;
  handlers: IssueHandlers;
}) {
  const root = useRef<HTMLElement>(null);
  const { issueKey, from } = selection;
  useEffect(() => {
    if (!issueKey || from === 'issues') return;
    reveal(root.current?.querySelector('.script-issue.selected'));
  }, [issueKey, from]);

  const blocking = issues.filter((issue) => issue.blocking);
  const others = issues.filter((issue) => !issue.blocking);
  return (
    <section ref={root} className="script-issues" aria-label="要你看一眼">
      <header className="script-pane-header">
        <h2>要你看一眼</h2>
        {issues.length > 0 && <Badge tone="warn">{issues.length}</Badge>}
        {blocking.length === 0 && issues.length > 0 && (
          <span className="muted">不处理也能继续</span>
        )}
      </header>
      {issues.length === 0 && (
        <p className="script-all-good">
          <CircleCheck size={16} aria-hidden />
          {simulated
            ? '没有发现要处理的。这一份只按格式拆，不理解剧情，请自己从头看一遍再确认。'
            : '没有发现要处理的。程序不理解剧情，请自己看一遍再确认。'}
        </p>
      )}
      {blocking.length > 0 && (
        <>
          <h3 className="script-issue-heading must">
            <CircleAlert size={14} aria-hidden />
            必须先处理（{blocking.length}）
          </h3>
          <Groups issues={blocking} selection={selection} handlers={handlers} />
        </>
      )}
      {others.length > 0 && (
        <>
          {blocking.length > 0 && (
            <h3 className="script-issue-heading">提醒（{others.length}），不处理也能继续</h3>
          )}
          <Groups issues={others} selection={selection} handlers={handlers} />
        </>
      )}
    </section>
  );
}

function Groups({
  issues,
  selection,
  handlers,
}: {
  issues: readonly BreakdownIssue[];
  selection: Selection;
  handlers: IssueHandlers;
}) {
  const groups = [...Map.groupBy(issues, (issue) => issue.code)];
  return groups.map(([code, own]) =>
    own.length > FOLD_OVER ? (
      <FoldedGroup key={code} code={code} issues={own} selection={selection} handlers={handlers} />
    ) : (
      <ul key={code} className="script-issue-list">
        {own.map((issue) => (
          <Issue key={issue.key} issue={issue} selection={selection} handlers={handlers} />
        ))}
      </ul>
    ),
  );
}

function FoldedGroup({
  code,
  issues,
  selection,
  handlers,
}: {
  code: IssueCode;
  issues: readonly BreakdownIssue[];
  selection: Selection;
  handlers: IssueHandlers;
}) {
  const { icon: Icon, many } = KINDS[code];
  const [open, setOpen] = useState(false);
  // 从原文或镜头点过来时自动展开。
  const wanted = issues.some((issue) => issue.key === selection.issueKey);
  const isOpen = open || wanted;
  const all = dismissAll(issues);
  return (
    <div className="script-issue-group">
      <div className="script-issue-title">
        <Icon size={15} aria-hidden />
        <strong>
          {issues.length} {many}
        </strong>
      </div>
      <div className="script-issue-options">
        <Button unlocked size="small" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
          {isOpen ? '收起' : '逐个看'}
        </Button>
        {all && (
          <Button size="small" variant="quiet" onClick={() => handlers.onDismiss(all.batches)}>
            全部：{all.label}
          </Button>
        )}
      </div>
      {isOpen && (
        <ul className="script-issue-list">
          {issues.map((issue) => (
            <Issue key={issue.key} issue={issue} selection={selection} handlers={handlers} />
          ))}
        </ul>
      )}
    </div>
  );
}

/** 每一个都有同样的“不用处理”时，可以一次全部标掉。 */
function dismissAll(issues: readonly BreakdownIssue[]) {
  const options = issues.map((issue) =>
    issue.options.find(
      (option) =>
        'operations' in option && option.operations.every((one) => one.type === 'dismiss'),
    ),
  );
  const [first] = options;
  if (!first || options.some((option) => option?.label !== first.label)) return null;
  const operations = options.flatMap((option) =>
    option && 'operations' in option ? option.operations : [],
  );
  // 一次保存的操作有上限，太多时分几次。
  const batches = Array.from({ length: Math.ceil(operations.length / OPERATIONS_MAX) }, (_, at) =>
    operations.slice(at * OPERATIONS_MAX, (at + 1) * OPERATIONS_MAX),
  );
  return { label: first.label, batches };
}

function Issue({
  issue,
  selection,
  handlers,
}: {
  issue: BreakdownIssue;
  selection: Selection;
  handlers: IssueHandlers;
}) {
  const { icon: Icon } = KINDS[issue.code];
  const [opened, setOpen] = useState(false);
  const selected = issue.key === selection.issueKey;
  // 从原文点过来的，直接看得到那一段。
  const isOpen = issue.items !== undefined && (opened || (selected && selection.from === 'source'));
  const choose = (option: IssueOption) => {
    handlers.onSelect(issue);
    if ('edit' in option) handlers.onEdit(option.edit);
    else handlers.onRun(option.operations);
  };
  return (
    <li
      className={classes('script-issue', selected && 'selected', issue.blocking && 'must')}
      data-issue={issue.key}
    >
      <button
        type="button"
        className="script-issue-title"
        aria-current={selected ? 'true' : undefined}
        onClick={() => handlers.onSelect(issue)}
      >
        <Icon size={15} aria-hidden />
        <strong>{issue.title}</strong>
      </button>
      <p className="script-issue-detail">{issue.detail}</p>
      <div className="script-issue-options">
        {issue.options.map((option, index) =>
          'edit' in option && option.edit.kind === 'line' && handlers.characters.length > 0 ? (
            <PickSpeaker
              key={option.label}
              label={option.label}
              handlers={handlers}
              onPick={(characterId) =>
                choose({
                  label: option.label,
                  operations: [
                    { type: 'edit_line', lineId: option.edit.id, changes: { characterId } },
                  ],
                })
              }
              onOpen={() => choose(option)}
            />
          ) : (
            <Button
              key={option.label}
              size="small"
              // 几种办法都可能对时，不突出第一个。
              variant={index === 0 && !issue.undecided ? undefined : 'quiet'}
              onClick={() => choose(option)}
            >
              {option.label}
              {'edit' in option && '…'}
            </Button>
          ),
        )}
        {issue.items && issue.items.length > 0 && (
          <Button
            unlocked
            size="small"
            variant="quiet"
            aria-expanded={isOpen}
            onClick={() => setOpen(!isOpen)}
          >
            {isOpen ? '收起' : '看是哪些'}
          </Button>
        )}
      </div>
      {isOpen && (
        <ul className="script-issue-items">
          {issue.items?.map((item) => (
            <Item key={item.paragraph} issue={issue} item={item} handlers={handlers} />
          ))}
        </ul>
      )}
    </li>
  );
}

/** 不知道是谁说的：角色都列在菜单里，点一下就好，几十句也不用一句句打开表单。 */
function PickSpeaker({
  label,
  handlers,
  onPick,
  onOpen,
}: {
  label: string;
  handlers: IssueHandlers;
  onPick: (characterId: string) => void;
  onOpen: () => void;
}) {
  return (
    <Menu
      align="end"
      trigger={
        <button type="button" className="button quiet small">
          {label}…
        </button>
      }
    >
      {handlers.characters.map(({ id, name }) => (
        <MenuItem key={id} onSelect={() => onPick(id)}>
          {name}
        </MenuItem>
      ))}
      <MenuItem onSelect={onOpen}>打开这个镜头改写…</MenuItem>
    </Menu>
  );
}

/** 合在一起问的其中一段：写了什么、模型为什么不拍，可以单独放进镜头，或者加成台词。 */
function Item({
  issue,
  item: { paragraph, text, words, why, options },
  handlers,
}: {
  issue: BreakdownIssue;
  item: IssueItem;
  handlers: IssueHandlers;
}) {
  const locate = () => handlers.onSelect({ ...issue, paragraphs: [paragraph], shotIds: [] });
  return (
    <li>
      <button type="button" className="script-issue-item" onClick={locate}>
        <span className="muted">
          第 {paragraph} 段{why && `，${OMIT_REASON_LABELS[why]}`}
        </span>
        <span>{words ? words.map((one) => `“${one}”`).join('、') : text.trim()}</span>
      </button>
      <div className="script-issue-item-options">
        {options.map(
          (option) =>
            ('operations' in option || option.edit.kind === 'shot') && (
              <Button
                key={option.label}
                size="small"
                variant="quiet"
                aria-label={`第 ${paragraph} 段：${option.label}`}
                onClick={() => {
                  locate();
                  if ('operations' in option) handlers.onRun(option.operations);
                  else handlers.onEdit(option.edit);
                }}
              >
                {option.label}
              </Button>
            ),
        )}
      </div>
    </li>
  );
}

import type { NameReplacement, SegmentPreview, VideoRequest } from '@green-fruit/shared';
import { Link } from 'react-router';
import { JumpButton } from './JumpButton.tsx';
import { voicesPath, writeSoundPath } from './links.ts';
import { Notice } from './ui/Notice.tsx';

/** 还要解决的问题、提醒、换掉的角色名，以及将要发给视频模型的提示词和素材。 */
export function PreviewDetails({
  preview,
  shotId,
}: {
  preview: SegmentPreview;
  /** 现在在哪个镜头的页面。同一段的别的镜头缺配音时，要过去才能处理。 */
  shotId?: string | undefined;
}) {
  const { request, modelLabel, problems, notes, links, replacements, estimated } = preview;
  return (
    <>
      {problems.length > 0 ? (
        <ProblemList problems={problems} links={links} shotId={shotId} />
      ) : (
        <Notice tone="success">
          <p>内容齐全，提示词检查通过。</p>
        </Notice>
      )}
      {notes.length > 0 && (
        <Notice tone="info">
          <ul className="notes">
            {notes.map((note) => (
              <li key={note}>
                <WithLink text={note} links={links} shotId={shotId} />
              </li>
            ))}
          </ul>
        </Notice>
      )}
      {replacements.length > 0 && <Replacements replacements={replacements} />}
      {estimated && <p className="muted">还没有配音的台词，时间按每秒约 4.5 个字估计。</p>}
      {request && <RequestDetails request={request} modelLabel={modelLabel} />}
    </>
  );
}

type Links = SegmentPreview['links'];

/** 还不能生成视频的原因，逐条列出。 */
export function ProblemList({
  problems,
  links,
  shotId,
}: {
  problems: readonly string[];
  links: Links;
  shotId?: string | undefined;
}) {
  return (
    <Notice tone="warning">
      <p>
        <strong>还不能生成视频：</strong>
      </p>
      <ul>
        {problems.map((problem) => (
          <li key={problem}>
            <WithLink text={problem} links={links} shotId={shotId} />
          </li>
        ))}
      </ul>
    </Notice>
  );
}

const PAGES = {
  look: { path: 'looks', text: '去看造型' },
  location: { path: 'locations', text: '去看地点' },
};

/** 要去别处处理的，后面带上去那里的入口。 */
function WithLink({
  text,
  links,
  shotId,
}: {
  text: string;
  links: Links;
  shotId?: string | undefined;
}) {
  const link = links.find((one) => one.text === text);
  if (!link) return text;
  return (
    <>
      {text}{' '}
      {link.kind === 'previz' ? (
        <JumpButton to="previz">去看白模</JumpButton>
      ) : link.kind === 'english' ? (
        <Link to={writeSoundPath(link.id)}>去写英文</Link>
      ) : link.kind === 'voice' ? (
        <Link to={voicesPath(link.id)}>去给角色定音色</Link>
      ) : link.kind === 'speech' && (shotId === undefined || link.id === shotId) ? (
        <JumpButton to="speech">去看配音</JumpButton>
      ) : link.kind === 'speech' ? (
        <Link to={`/shots/${link.id}#speech`}>去那个镜头看配音</Link>
      ) : (
        <Link to={`/${PAGES[link.kind].path}/${link.id}`}>{PAGES[link.kind].text}</Link>
      )}
    </>
  );
}

/** 角色名是按字面替换的，名字恰好是普通词语时会换错，所以把每一处都列出来。 */
function Replacements({ replacements }: { replacements: NameReplacement[] }) {
  return (
    <section aria-label="角色名的替换" className="replacements">
      <p>下面这些字会当作角色名换掉。如果有哪一处不是指这个角色，请换个写法：</p>
      <ul>
        {replacements.map(({ name, identity, count, places }) => (
          <li key={`${name} ${identity}`}>
            <strong>
              {name} → {identity}
            </strong>
            ，共 {count} 处
            <ul>
              {places.map(({ where, sentence, positions }) => (
                <li key={`${where} ${sentence}`} className="muted">
                  {where}：<Marked sentence={sentence} positions={positions} length={name.length} />
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Marked({
  sentence,
  positions,
  length,
}: {
  sentence: string;
  positions: number[];
  length: number;
}) {
  return (
    <>
      {sentence.slice(0, positions[0])}
      {positions.map((at, index) => (
        <span key={at}>
          <mark>{sentence.slice(at, at + length)}</mark>
          {sentence.slice(at + length, positions[index + 1])}
        </span>
      ))}
    </>
  );
}

const KIND_LABELS = { image: '图片', video: '视频', audio: '音频' } as const;
function RequestDetails({ request, modelLabel }: { request: VideoRequest; modelLabel: string }) {
  const counts = { image: 0, video: 0, audio: 0 };
  const materials = request.materials.map((material) => {
    counts[material.kind] += 1;
    return { ref: `${KIND_LABELS[material.kind]}${counts[material.kind]}`, label: material.label };
  });
  return (
    <details>
      <summary>查看将要发给 {modelLabel} 的内容</summary>
      <p className="muted">
        由系统根据上面的字段拼出，不能直接修改。共 {request.durationSeconds} 秒，
        {request.prompt.length} 个字符。角色名换成了“人物1”这样的固定身份。
      </p>
      <dl className="pairs">
        {materials.map(({ ref, label }) => (
          <div key={ref}>
            <dt>{ref}</dt>
            <dd>{label}</dd>
          </div>
        ))}
      </dl>
      <pre className="prompt">{request.prompt}</pre>
    </details>
  );
}

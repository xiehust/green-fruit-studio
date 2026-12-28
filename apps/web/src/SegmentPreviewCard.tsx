import type { NameReplacement, SegmentPreview, VideoRequest } from '@green-fruit/shared';
import { LoadedView } from './LoadedView.tsx';
import { useLoad } from './useLoad.ts';

/** 按已保存的内容，显示将要发给视频模型的提示词和素材，以及还要解决的问题。 */
export function SegmentPreviewCard({
  segmentId,
  unsaved,
}: {
  segmentId: string;
  /** 上面的表单里有没有还没保存的改动。 */
  unsaved: boolean;
}) {
  const { state, reload } = useLoad<SegmentPreview>(`/api/segments/${segmentId}/preview`);
  return (
    <section className="card wide block">
      <h2>生成前检查</h2>
      {unsaved && (
        <p className="notice warning">
          上面有没保存的改动。这里检查的是上次保存的内容，保存后会重新检查。
        </p>
      )}
      <LoadedView state={state} reload={reload}>
        {({ request, problems, notes, replacements }) => (
          <>
            {problems.length > 0 ? (
              <div className="notice warning">
                <p>还不能生成视频：</p>
                <ul>
                  {problems.map((problem) => (
                    <li key={problem}>{problem}</li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="notice success">内容齐全，提示词检查通过。生成视频的功能还没有做好。</p>
            )}
            {notes.length > 0 && (
              <ul className="notes">
                {notes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            )}
            {replacements.length > 0 && <Replacements replacements={replacements} />}
            {request?.materials.some((material) => material.kind === 'audio') && (
              <p className="muted">还没有配音，台词的时间按每秒约 4.5 个字估计。</p>
            )}
            {request && <RequestDetails request={request} />}
          </>
        )}
      </LoadedView>
    </section>
  );
}

/** 角色名是按字面替换的，名字恰好是普通词语时会换错，所以把每一处都列出来。 */
function Replacements({ replacements }: { replacements: NameReplacement[] }) {
  return (
    <section aria-label="角色名的替换">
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

function RequestDetails({ request }: { request: VideoRequest }) {
  const counts = { image: 0, audio: 0 };
  const materials = request.materials.map((material) => {
    counts[material.kind] += 1;
    const name = material.kind === 'image' ? '图片' : '音频';
    return { ref: `${name}${counts[material.kind]}`, label: material.label };
  });
  return (
    <details>
      <summary>查看将要发给 {request.modelLabel} 的内容</summary>
      <p className="muted">
        由系统根据上面的字段拼出，不能直接修改。共 {request.durationSeconds} 秒，
        {request.prompt.length} 个字符。角色名换成了“人物1”这样的固定身份。
      </p>
      <dl>
        {materials.map(({ ref, label }) => (
          <div key={ref} className="pair">
            <dt>{ref}</dt>
            <dd>{label}</dd>
          </div>
        ))}
      </dl>
      <pre className="prompt">{request.prompt}</pre>
    </details>
  );
}

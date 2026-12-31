import type { BatchBlocked, BatchItem, BatchQuote } from '@green-fruit/shared';
import { Link, useLocation } from 'react-router';
import { batchReasonPath } from '../links.ts';
import { Checkbox } from '../ui/Field.tsx';
import { describeCents, describePrice, describeWork, shotsLabel } from './words.ts';

/** 逐段列出要做什么、多少钱，可以勾掉；不能做的另外列，写明原因和去哪里处理。 */
export function BatchList({
  quote,
  excluded,
  onExclude,
}: {
  quote: BatchQuote;
  /** 勾掉的段。 */
  excluded: readonly string[];
  onExclude: (segmentIds: string[]) => void;
}) {
  const { items, blocked, done, expired } = quote;
  const isOff = (item: BatchItem) => excluded.includes(item.segmentId);
  const toggle = (some: readonly BatchItem[], on: boolean) => {
    const ids = some.map(({ segmentId }) => segmentId);
    const others = excluded.filter((id) => !ids.includes(id));
    onExclude(on ? others : [...others, ...ids]);
  };
  const scenes = [...Map.groupBy(items, (item) => item.sceneId).values()];
  // 每一段都一样的只在上面说一遍，一场几十个镜头时，各自要留意的才看得到。
  const shared =
    items.length > 1
      ? (items[0]?.warnings ?? []).filter(
          ({ text, speechShotId }) =>
            !speechShotId &&
            items.every(({ warnings }) => warnings.some((one) => one.text === text)),
        )
      : [];
  const isShared = (text: string) => shared.some((one) => one.text === text);
  const notes = [...new Set(items.flatMap(({ video }) => (video ? priceNote(video) : [])))];
  return (
    <div className="batch-list">
      {shared.map(({ text }) => (
        <p key={text} className="warning-text">
          每一段都要留意：{text}
        </p>
      ))}
      {scenes.map((own) => (
        <section key={own[0]?.sceneId} aria-label={own[0]?.sceneLabel}>
          <div className="batch-scene">
            <Checkbox checked={!own.every(isOff)} onChange={(on) => toggle(own, on)}>
              <strong>{own[0]?.sceneLabel}</strong>
            </Checkbox>
          </div>
          <ul className="plain-list">
            {own.map((item) => (
              <li key={item.segmentId} className="batch-item">
                <Checkbox checked={!isOff(item)} onChange={(on) => toggle([item], on)}>
                  {shotsLabel(item.shots)}
                </Checkbox>
                <div>
                  <p>{describeWork(item)}</p>
                  <p className="muted">
                    {item.video && `${item.video.modelLabel}（${item.video.modeLabel}），`}
                    {describePrice(item)}
                  </p>
                  {item.warnings
                    .filter(({ text }) => !isShared(text))
                    .map((warning) => (
                      <p key={warning.text} className="warning-text">
                        {warning.text}
                        {warning.speechShotId && (
                          <>
                            。
                            <Link to={`/shots/${warning.speechShotId}#speech`}>去补上真的声音</Link>
                          </>
                        )}
                      </p>
                    ))}
                </div>
                <span className="nowrap">{describeCents(item)}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {notes.map((note) => (
        <p key={note} className="muted">
          {note}
        </p>
      ))}
      {blocked.length > 0 && <Blocked blocked={blocked} />}
      {(done > 0 || expired > 0) && (
        <p className="muted">
          {[
            done > 0 && `另有 ${done} 段不用做，已经有了`,
            expired > 0 && `${expired} 段的视频可能过期，这次不做`,
          ]
            .filter(Boolean)
            .join('；')}
          。
        </p>
      )}
    </div>
  );
}

const priceNote = ({ modelLabel, modeLabel, priceNote: note }: NonNullable<BatchItem['video']>) =>
  `${modelLabel}（${modeLabel}）：${note}`;

function Blocked({ blocked }: { blocked: BatchBlocked[] }) {
  const { pathname } = useLocation();
  return (
    <section aria-label="现在不能做的" className="batch-blocked">
      <h3>现在不能做的（{blocked.length} 段）</h3>
      <ul className="plain-list">
        {blocked.map(({ segmentId, shots, reasons }) => (
          <li key={segmentId} className="batch-item">
            <span>{shotsLabel(shots)}</span>
            <ul className="plain-list">
              {reasons.map((reason) => (
                <li key={reason.text}>
                  {reason.text} <Link to={batchReasonPath(reason, pathname)}>去处理</Link>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  );
}

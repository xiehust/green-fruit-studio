import type { Candidate } from '@green-fruit/shared';
import { useState } from 'react';
import { classes } from '../ui/classes.ts';
import type { NamedCandidate } from './Compare.tsx';
import type { SyncPlayer } from './sync-player.ts';
import { CandidateInfo, CaptionLine, SyncedVideo, VideoProblem } from './Tile.tsx';

/** 两个候选叠在一起，拖中间的线，左边看一个、右边看另一个，同一处的差别最明显。 */
export function Overlay({
  left,
  right,
  width,
  player,
  captions,
  expired,
}: {
  left: NamedCandidate;
  right: NamedCandidate;
  width: number;
  player: SyncPlayer;
  captions: boolean;
  expired: Candidate | undefined;
}) {
  /** 线在哪里，从左边数百分之几。 */
  const [split, setSplit] = useState(50);
  return (
    <div className="overlay">
      <div
        className={classes('tile-picture', left.aspectRatio === '16:9' && 'landscape')}
        style={{ width }}
      >
        <SyncedVideo key={right.jobId} candidate={right} player={player} />
        <div className="overlay-top" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}>
          <SyncedVideo key={left.jobId} candidate={left} player={player} />
        </div>
        <span className="tile-number" aria-hidden="true">
          {left.number}
        </span>
        <span className="tile-number right" aria-hidden="true">
          {right.number}
        </span>
        <span className="overlay-line" style={{ left: `${split}%` }} aria-hidden="true" />
        <input
          type="range"
          className="overlay-slider"
          aria-label={`分界线：左边是候选 ${left.number}，右边是候选 ${right.number}`}
          aria-valuetext={`左边占百分之 ${split}`}
          min={0}
          max={100}
          value={split}
          onChange={(event) => setSplit(Number(event.target.value))}
        />
        {captions && <CaptionLine player={player} captions={left.captions} />}
        {[left, right].map((candidate) => (
          <div key={candidate.jobId} className="overlay-half">
            <VideoProblem candidate={candidate} player={player} />
          </div>
        ))}
      </div>
      <div className="overlay-info">
        {[
          { candidate: left, label: '左边' },
          { candidate: right, label: '右边' },
        ].map(({ candidate, label }) => (
          <article
            key={candidate.jobId}
            id={`candidate-${candidate.jobId}`}
            tabIndex={-1}
            aria-label={`候选 ${candidate.number}`}
          >
            <CandidateInfo
              candidate={candidate}
              label={label}
              isExpired={candidate.jobId === expired?.jobId}
            />
          </article>
        ))}
      </div>
    </div>
  );
}

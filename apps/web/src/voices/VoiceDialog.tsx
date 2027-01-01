import type { Character, Voice } from '@green-fruit/shared';
import { useState } from 'react';
import { api } from '../api.ts';
import { LoadedView } from '../LoadedView.tsx';
import { Problem } from '../Problems.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { Button } from '../ui/Button.tsx';
import { Modal } from '../ui/Modal.tsx';
import { useAction } from '../useAction.ts';
import { useLoad } from '../useLoad.ts';
import { useVoices } from './useVoices.ts';
import { VoiceField } from './VoiceField.tsx';

/** 不离开设定页，给一个人选音色、听试听。选好存下来，关掉就是没有改。 */
export function VoiceDialog({
  character,
  onClose,
  onSaved,
}: {
  /** null 是没有打开。 */
  character: Character | null;
  onClose: () => void;
  onSaved: OnSaved;
}) {
  return (
    <Modal open={character !== null} onClose={onClose} title={`${character?.name ?? ''}的音色`}>
      {character && (
        <Loaded key={character.id} character={character} onClose={onClose} onSaved={onSaved} />
      )}
    </Modal>
  );
}

/** 存好了，或者做了试听。voiceId 是现在存着的音色。 */
type OnSaved = (voiceId: string | null) => Promise<unknown>;
type Props = { character: Character; onClose: () => void; onSaved: OnSaved };
function Loaded(props: Props) {
  const { state, reload } = useLoad<Voice[]>('/api/voices');
  return (
    <div className="modal-body">
      <LoadedView state={state} reload={reload}>
        {(voices) => <Picker {...props} loaded={voices} />}
      </LoadedView>
    </div>
  );
}

function Picker({ character, onClose, onSaved, loaded }: Props & { loaded: Voice[] }) {
  const voices = useVoices(loaded);
  const [voiceId, setVoiceId] = useState(character.voiceId ?? '');
  const { run, busy, problem } = useAction();
  const isSame = voiceId === (character.voiceId ?? '');
  const save = () =>
    run('换好', async () => {
      await api('PATCH', `/api/characters/${character.id}`, {
        body: {
          ...{ version: character.version, saveId: crypto.randomUUID() },
          voiceId: voiceId || null,
        },
      });
      await onSaved(voiceId || null);
      onClose();
    });
  return (
    <form
      className="form"
      onSubmit={(event) => {
        event.preventDefault();
        // 付费的试听按钮也在这个框里，不能跟着提交外面的表单。
        event.stopPropagation();
        void save();
      }}
    >
      <VoiceField
        workId={character.work.id}
        voices={voices.latest}
        value={voiceId}
        onChange={setVoiceId}
        // 做好的试听，外面那一行马上也能用。
        read={async () => {
          const isRead = await voices.read();
          await onSaved(character.voiceId);
          return isRead;
        }}
        from={`/works/${character.work.id}/settings`}
      />
      <RefreshProblem problem={voices.problem} refresh={voices.refresh} />
      <Problem text={problem} />
      <div className="actions">
        <Button type="submit" variant="primary" disabled={busy || isSame}>
          就用这个音色
        </Button>
        <Button onClick={onClose}>{isSame ? '关掉' : '先不换'}</Button>
      </div>
    </form>
  );
}

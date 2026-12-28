import { ALIAS_SEPARATORS, type Character, type Voice } from '@green-fruit/shared';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { ReferenceState } from '../ApprovalBadge.tsx';
import { api } from '../api.ts';
import { ItemActions } from '../ItemActions.tsx';
import { LoadedView } from '../LoadedView.tsx';
import { SaveSection } from '../SaveSection.tsx';
import { SettingFields, type SettingForm, ShortNameHint } from '../SettingFields.tsx';
import { useLoad } from '../useLoad.ts';
import { sameContent, useVersionedForm } from '../useVersionedForm.ts';

export function CharacterPage() {
  const { id = '' } = useParams();
  const { state, reload } = useLoad<Character>(`/api/characters/${encodeURIComponent(id)}`);
  const voices = useLoad<Voice[]>('/api/voices');
  return (
    <LoadedView state={state} reload={reload}>
      {(character) => (
        <LoadedView state={voices.state} reload={voices.reload}>
          {(list) => <CharacterEditor key={character.id} loaded={character} voices={list} />}
        </LoadedView>
      )}
    </LoadedView>
  );
}

interface CharacterForm extends SettingForm {
  /** 几个别名写在一起，用顿号隔开。 */
  aliases: string;
  /** 空字符串表示暂不选。 */
  voiceId: string;
}

const toForm = (character: Character): CharacterForm => ({
  name: character.name,
  description: character.appearance,
  aliases: character.aliases.join('、'),
  voiceId: character.voiceId ?? '',
});

/** 拆开写在一起的别名，去掉空的和重复的。 */
const splitAliases = (text: string) => [
  ...new Set(
    text
      .split(new RegExp(ALIAS_SEPARATORS, 'g'))
      .map((alias) => alias.trim())
      .filter((alias) => alias !== ''),
  ),
];

/** 在写在一起的别名里加上或去掉一个。 */
function withAlias(text: string, alias: string, included: boolean): string {
  const others = splitAliases(text).filter((one) => one !== alias);
  return (included ? [...others, alias] : others).join('、');
}

/** 只提交改过的字段。 */
function toChanges(form: CharacterForm, saved: Character) {
  const next = {
    name: form.name.trim(),
    aliases: splitAliases(form.aliases),
    appearance: form.description.trim(),
    voiceId: form.voiceId || null,
  };
  const changed = Object.entries(next).filter(
    ([field, value]) => !sameContent(value, saved[field as keyof Character]),
  );
  return { changes: Object.fromEntries(changed) };
}

function CharacterEditor({ loaded, voices }: { loaded: Character; voices: Voice[] }) {
  const url = `/api/characters/${loaded.id}`;
  const [disabled, setDisabled] = useState(loaded.disabledAt !== null);
  const editor = useVersionedForm<Character, CharacterForm>({
    loaded,
    toForm,
    toChanges,
    send: (body) => api('PATCH', url, { body }),
  });
  const { form, edit, saved } = editor;
  const renamed = form.name.trim() !== saved.name;
  /** 称呼刚改动时，把旧称呼加进别名，镜头里原来的写法就不用改；改回原样时去掉。 */
  function editFields(fields: SettingForm) {
    const renaming = fields.name.trim() !== saved.name;
    const aliases =
      renaming === renamed ? form.aliases : withAlias(form.aliases, saved.name, renaming);
    edit({ ...form, ...fields, aliases });
  }
  const voiceName = (id: string | null) => {
    if (!id) return '暂不选';
    return voices.find((voice) => voice.id === id)?.name ?? '原来的音色已不在列表里，请重新选择';
  };

  return (
    <>
      <p>
        <Link to={`/works/${loaded.work.id}/settings`}>← {loaded.work.name}：角色和地点</Link>
      </p>
      <h1>
        {saved.name}
        {disabled && <span className="badge">已停用</span>}
      </h1>
      <section className="block">
        <div className="title-row">
          <h2>造型</h2>
          <Link to={`/characters/${loaded.id}/looks/new`} className="button">
            新建造型
          </Link>
        </div>
        {saved.looks.length === 0 ? (
          <p className="empty">还没有造型。新建造型后，上传参考图并定稿。</p>
        ) : (
          <table>
            <tbody>
              {saved.looks.map((look) => (
                <tr key={look.id}>
                  <td>
                    <Link to={`/looks/${look.id}`}>{look.name}</Link>
                  </td>
                  <td>
                    <ReferenceState item={look} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <form
        className="card block"
        onSubmit={(event) => {
          event.preventDefault();
          void editor.save();
        }}
      >
        <SettingFields kind="character" form={form} onChange={editFields} />
        {renamed && (
          <label className="choice">
            <input
              type="checkbox"
              checked={splitAliases(form.aliases).includes(saved.name)}
              onChange={(event) =>
                edit({
                  ...form,
                  aliases: withAlias(form.aliases, saved.name, event.target.checked),
                })
              }
            />
            把旧称呼“{saved.name}”留作别名（“女孩”这样的普通词语建议不留）
          </label>
        )}
        <p className="muted">
          修改称呼或外貌后，这个角色的造型需要重新定稿；在那之前，镜头仍用原来的定稿，也不会提示可能过期。改别名和音色不用。
        </p>
        <label>
          别名（可以不填，几个之间用顿号隔开）
          <input
            value={form.aliases}
            onChange={(event) => edit({ ...form, aliases: event.target.value })}
            placeholder="例如林小雨的别名：小雨、小林"
          />
        </label>
        <ShortNameHint names={splitAliases(form.aliases)} />
        <p className="muted">写镜头时，别名和称呼一样会认成这个角色。</p>
        <label>
          音色
          <select
            value={form.voiceId}
            onChange={(event) => edit({ ...form, voiceId: event.target.value })}
          >
            <option value="">暂不选</option>
            {form.voiceId && !voices.some((voice) => voice.id === form.voiceId) && (
              <option value={form.voiceId}>{voiceName(form.voiceId)}</option>
            )}
            {voices.map((voice) => (
              <option key={voice.id} value={voice.id}>
                {voice.simulated && '［模拟］'}
                {voice.name}：{voice.description}
              </option>
            ))}
          </select>
        </label>
        {voices.some((voice) => voice.simulated) && (
          <p className="muted">
            标有“模拟”的音色只用来走通流程：能听出是不同的人，但只是起伏的单音，不是说话。换音色后，已有的配音要重做。
          </p>
        )}
        <SaveSection
          editor={editor}
          describe={(character) => [
            { label: '固定称呼', value: character.name },
            { label: '别名', value: character.aliases.join('、') },
            { label: '关键外貌描述', value: character.appearance },
            { label: '音色', value: voiceName(character.voiceId) },
          ]}
        />
      </form>
      <ItemActions
        label="角色"
        name={saved.name}
        url={url}
        disabled={disabled}
        hasApproved={saved.looks.some((look) => look.status !== 'none')}
        parentPath={`/works/${loaded.work.id}/settings`}
        onChanged={() => setDisabled(!disabled)}
      />
    </>
  );
}

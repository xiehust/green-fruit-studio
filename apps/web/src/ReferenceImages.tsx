import {
  EXTRA_IMAGES_MAX,
  EXTRA_PURPOSES,
  IMAGE_CONTENT_TYPES,
  IMAGE_LIMITS,
  IMAGE_PURPOSE_LABELS,
  type ImagePurpose,
  imageWarnings,
  mediaUrl,
  REQUIRED_PURPOSES,
  type Reference,
  type ReferenceImage,
} from '@green-fruit/shared';
import { useState } from 'react';
import { ApiFailure, api } from './api.ts';

/** 一次上传。重试时用同一个编号，不会重复放上去。 */
interface Upload {
  file: File;
  requestId: string;
  replaces: string | undefined;
}

/** 上传、更换和移除参考图。每次操作之后，不管成不成功都调用 onChanged 读取最新的图片。 */
export function ReferenceImages({
  reference,
  url,
  onChanged,
}: {
  reference: Pick<Reference, 'kind' | 'images'>;
  url: string;
  onChanged: () => Promise<void>;
}) {
  const { kind, images } = reference;
  const of = (purpose: ImagePurpose) => images.filter((image) => image.purpose === purpose);
  return (
    <section className="card wide block">
      <h2>参考图</h2>
      <p className="notice warning">
        只能使用虚构人物。不要上传真实演员或其他真人的照片，也不要上传看得出是某个真人的图。
      </p>
      <p className="muted">
        PNG、JPEG 或 WebP，每张不超过 {IMAGE_LIMITS.maxBytes / 1024 / 1024} MB，宽和高都在{' '}
        {IMAGE_LIMITS.minSide} 到 {IMAGE_LIMITS.maxSide} 像素之间。
      </p>
      <div className="images">
        {REQUIRED_PURPOSES[kind].map((purpose) => (
          <ImageSlot
            key={purpose}
            purpose={purpose}
            note="必需"
            image={of(purpose)[0]}
            url={url}
            onChanged={onChanged}
          />
        ))}
        {EXTRA_PURPOSES[kind].flatMap((purpose) => [
          ...of(purpose).map((image) => (
            <ExtraImage key={image.id} image={image} url={url} onChanged={onChanged} />
          )),
          of(purpose).length < EXTRA_IMAGES_MAX && (
            <ImageSlot
              key={purpose}
              purpose={purpose}
              note={`可选，最多 ${EXTRA_IMAGES_MAX} 张`}
              image={undefined}
              url={url}
              onChanged={onChanged}
            />
          ),
        ])}
      </div>
    </section>
  );
}

function ImageSlot({
  purpose,
  note,
  image,
  url,
  onChanged,
}: {
  purpose: ImagePurpose;
  note: string;
  image: ReferenceImage | undefined;
  url: string;
  onChanged: () => Promise<void>;
}) {
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  /** 不确定有没有成功的那一次，可以原样重试。 */
  const [unconfirmed, setUnconfirmed] = useState<Upload | null>(null);
  const label = IMAGE_PURPOSE_LABELS[purpose];

  async function upload(attempt: Upload) {
    setUnconfirmed(null);
    if (attempt.file.size > IMAGE_LIMITS.maxBytes) {
      return setProblem(`文件太大，不能超过 ${IMAGE_LIMITS.maxBytes / 1024 / 1024} MB`);
    }
    setBusy(true);
    setProblem('');
    const query = new URLSearchParams({ purpose, requestId: attempt.requestId });
    if (attempt.replaces) query.set('replaces', attempt.replaces);
    try {
      await api('POST', `${url}/images?${query}`, { body: attempt.file });
      await onChanged();
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      if (error.uncertain) setUnconfirmed(attempt);
      if (error.code === 'version_conflict') await onChanged();
      setProblem(
        error.uncertain
          ? `不确定有没有上传成功：${error.message}`
          : `没有上传成功：${error.message}`,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <figure>
      {image ? <Picture image={image} /> : <div className="no-image">还没有图</div>}
      <figcaption>
        <strong>{label}</strong> <span className="muted">（{note}）</span>
        {image && <ImageDetails image={image} />}
      </figcaption>
      {problem && (
        <p className="notice error" role="alert">
          {problem}
        </p>
      )}
      <div className="actions">
        {busy ? (
          <span className="muted">正在上传…</span>
        ) : (
          <label className="button">
            {image ? '更换' : '上传'}
            {label}
            <input
              type="file"
              className="visually-hidden"
              accept={IMAGE_CONTENT_TYPES.join(',')}
              onChange={(event) => {
                const file = event.target.files?.[0];
                // 清空后，再选同一个文件也会触发。
                event.target.value = '';
                if (file) {
                  void upload({ file, requestId: crypto.randomUUID(), replaces: image?.id });
                }
              }}
            />
          </label>
        )}
        {unconfirmed && !busy && (
          <button type="button" onClick={() => void upload(unconfirmed)}>
            再试一次
          </button>
        )}
      </div>
    </figure>
  );
}

function ExtraImage({
  image,
  url,
  onChanged,
}: {
  image: ReferenceImage;
  url: string;
  onChanged: () => Promise<void>;
}) {
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const label = IMAGE_PURPOSE_LABELS[image.purpose];

  async function remove() {
    if (!window.confirm(`移除这张${label}图？已有的定稿不受影响。`)) return;
    setBusy(true);
    setProblem('');
    try {
      await api('DELETE', `${url}/images/${image.id}`);
      await onChanged();
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      setProblem(`${error.uncertain ? '不确定有没有移除' : '没有移除'}：${error.message}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <figure>
      <Picture image={image} />
      <figcaption>
        <strong>{label}</strong>
        <ImageDetails image={image} />
      </figcaption>
      {problem && (
        <p className="notice error" role="alert">
          {problem}
        </p>
      )}
      <div className="actions">
        <button type="button" disabled={busy} onClick={() => void remove()}>
          移除
        </button>
      </div>
    </figure>
  );
}

/** 缩小显示，点开看原图。 */
export function Picture({ image }: { image: ReferenceImage }) {
  return (
    <a href={mediaUrl(image.id)} target="_blank" rel="noreferrer">
      <img
        src={mediaUrl(image.id)}
        alt={IMAGE_PURPOSE_LABELS[image.purpose]}
        width={image.width}
        height={image.height}
        loading="lazy"
      />
    </a>
  );
}

function ImageDetails({ image }: { image: ReferenceImage }) {
  return (
    <>
      <span className="muted">
        {' '}
        {image.width}×{image.height}
      </span>
      {imageWarnings(image).map((warning) => (
        <span key={warning} className="warning-text">
          {warning}
        </span>
      ))}
    </>
  );
}

import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  createSecretKey,
  randomBytes,
} from 'node:crypto';

/** 加密后存进数据库的样子。 */
export interface SealedSecret {
  /** 密文，末尾 16 字节是校验码。 */
  ciphertext: Buffer;
  nonce: Buffer;
  /** 用哪把主密钥加密的。换过主密钥时靠它认出来。 */
  masterFingerprint: string;
}

/**
 * 用服务器的主密钥加密和解密。
 * context 说明这份密文属于谁、是哪一项，解密时必须完全一样，所以密文挪到别处就解不开。
 */
export interface SecretBox {
  readonly masterFingerprint: string;
  seal(secret: string, context: readonly string[]): SealedSecret;
  /** 校验不通过时抛出。 */
  open(sealed: SealedSecret, context: readonly string[]): string;
}

const ALGORITHM = 'aes-256-gcm';
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export const HOW_TO_MAKE_SECRETS_KEY =
  '用 openssl rand -hex 32 生成一个，写进服务器的环境变量 SECRETS_KEY（.env 文件），再重新启动';

/** 从环境变量的值建立。没有设置时为 null：服务照常运行，只是不能保存密钥。 */
export function createSecretBox(value: string | undefined): SecretBox | null {
  if (!value) return null;
  if (!/^[0-9a-f]{64}$/i.test(value)) {
    throw new Error(`SECRETS_KEY 必须是 64 个十六进制字符。${HOW_TO_MAKE_SECRETS_KEY}`);
  }
  const master = createSecretKey(value, 'hex');
  const masterFingerprint = createHmac('sha256', master)
    .update('green-fruit-studio master key fingerprint')
    .digest('hex')
    .slice(0, 16);
  const contextBytes = (context: readonly string[]) => Buffer.from(JSON.stringify(context));

  return {
    masterFingerprint,
    seal(secret, context) {
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv(ALGORITHM, master, nonce, { authTagLength: TAG_BYTES });
      cipher.setAAD(contextBytes(context));
      const ciphertext = Buffer.concat([
        cipher.update(secret, 'utf8'),
        cipher.final(),
        cipher.getAuthTag(),
      ]);
      return { ciphertext, nonce, masterFingerprint };
    },
    open({ ciphertext, nonce }, context) {
      const decipher = createDecipheriv(ALGORITHM, master, nonce, { authTagLength: TAG_BYTES });
      decipher.setAAD(contextBytes(context));
      decipher.setAuthTag(ciphertext.subarray(-TAG_BYTES));
      return Buffer.concat([
        decipher.update(ciphertext.subarray(0, -TAG_BYTES)),
        decipher.final(),
      ]).toString('utf8');
    },
  };
}

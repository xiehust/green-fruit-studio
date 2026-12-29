import { expect, test } from 'vitest';
import { loadConfig } from '../src/config.ts';

const env = {
  PGHOST: 'db',
  PGUSER: 'studio',
  PGDATABASE: 'studio',
  PGPASSWORD: 'database-password-value',
  SESSION_SECRET: 'x'.repeat(32),
};

test('默认只监听本机，不相信任何转发头', () => {
  expect(loadConfig(env)).toMatchObject({
    host: '127.0.0.1',
    port: 4100,
    app: { appOrigin: 'http://127.0.0.1:4100', trustedProxies: [] },
  });
});

test('缺少密钥或密码时拒绝启动，错误信息里没有变量的值', () => {
  expect(() => loadConfig({ ...env, PGPASSWORD: '' })).toThrow('PGPASSWORD');
  expect(() => loadConfig({ ...env, SESSION_SECRET: 'too-short-value' })).toThrow('SESSION_SECRET');
  expect(() => loadConfig({ ...env, SESSION_SECRET: 'too-short-value' })).not.toThrow(
    'too-short-value',
  );
});

test('对外地址必须用 https，并指明反向代理', () => {
  const load = (APP_ORIGIN: string, TRUSTED_PROXIES = '') =>
    loadConfig({ ...env, APP_ORIGIN, TRUSTED_PROXIES }).app;
  expect(() => load('http://studio.example')).toThrow('https');
  expect(() => load('https://studio.example')).toThrow('TRUSTED_PROXIES');
  expect(load('https://studio.example/', '127.0.0.1, 172.18.0.0/16')).toMatchObject({
    appOrigin: 'https://studio.example',
    trustedProxies: ['127.0.0.1', '172.18.0.0/16'],
  });
});

test.each([
  '10.0.0',
  'proxy.internal',
  '172.18.0.0/33',
  '172.18.0.0/',
  '127.0.0.1/8/8',
  '0.0.0.0/0',
  '::/0',
  '127.0.0.1, x',
])('TRUSTED_PROXIES 无效或会相信所有人时拒绝启动：%s', (TRUSTED_PROXIES) => {
  const load = () => loadConfig({ ...env, APP_ORIGIN: 'https://studio.example', TRUSTED_PROXIES });
  expect(load).toThrow('TRUSTED_PROXIES');
});

test('主密钥可以不填；写错时拒绝启动，不输出它的值', () => {
  const load = (extra: object) => loadConfig({ ...env, ...extra }).app.models;
  expect(load({}).secrets).toBeNull();
  expect(load({ SECRETS_KEY: '' }).secrets).toBeNull();
  expect(load({ SECRETS_KEY: 'ab'.repeat(32) }).secrets).not.toBeNull();
  expect(() => load({ SECRETS_KEY: 'too-short-value' })).toThrow('SECRETS_KEY');
  expect(() => load({ SECRETS_KEY: 'too-short-value' })).not.toThrow('too-short-value');
});

test('放行的模型地址写错时拒绝启动', () => {
  expect(() => loadConfig({ ...env, MODEL_ALLOWED_HOSTS: '127.0.0.1' })).toThrow(
    'MODEL_ALLOWED_HOSTS',
  );
});

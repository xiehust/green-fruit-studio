import { afterAll, beforeAll, expect, test } from 'vitest';
import { ORIGIN, type Studio, startStudio } from '../../../test/support/studio.ts';
import { PUBLIC_ROUTES } from '../src/access.ts';

let studio: Studio;

beforeAll(async () => {
  studio = await startStudio({ webRoot: import.meta.dirname });
  studio.app.get('/api/added-without-any-config', async () => 'secret');
});
afterAll(() => studio.stop());

test('公开路由只有健康检查、登录和界面文件', () => {
  expect([...PUBLIC_ROUTES].sort()).toEqual(['GET /*', 'GET /api/health', 'POST /api/session']);
});

test('未登录时，其他接口都返回 401，包括忘记配置权限的新接口和未知地址', async () => {
  const id = crypto.randomUUID();
  const checks = [
    ['GET', '/api/session'],
    ['DELETE', '/api/session'],
    ['GET', '/api/members'],
    ['POST', '/api/members'],
    ['POST', `/api/members/${id}/disable`],
    ['GET', '/api/changes'],
    ['POST', '/api/viewing'],
    ['GET', '/api/works'],
    ['POST', '/api/works'],
    ['GET', `/api/works/${id}`],
    ['PATCH', `/api/works/${id}`],
    ['GET', `/api/works/${id}/settings`],
    ['POST', `/api/works/${id}/characters`],
    ['POST', `/api/works/${id}/locations`],
    ['POST', `/api/characters/${id}/looks`],
    ...['characters', 'looks', 'locations'].flatMap(
      (table) =>
        [
          ['GET', `/api/${table}/${id}`],
          ['PATCH', `/api/${table}/${id}`],
          ['DELETE', `/api/${table}/${id}`],
          ['POST', `/api/${table}/${id}/disable`],
          ['POST', `/api/${table}/${id}/restore`],
        ] as const,
    ),
    ...['looks', 'locations'].flatMap(
      (table) =>
        [
          ['POST', `/api/${table}/${id}/images`],
          ['DELETE', `/api/${table}/${id}/images/${id}`],
          ['POST', `/api/${table}/${id}/approvals`],
        ] as const,
    ),
    ['GET', '/api/home'],
    ['GET', `/api/works/${id}/summary`],
    ['GET', `/api/works/${id}/episodes`],
    ['POST', `/api/works/${id}/episodes`],
    ['POST', `/api/episodes/${id}/scenes`],
    ['POST', `/api/scenes/${id}/shots`],
    ['GET', `/api/episodes/${id}`],
    ['GET', `/api/shots/${id}`],
    ...['episodes', 'scenes', 'shots'].flatMap(
      (table) =>
        [
          ['PATCH', `/api/${table}/${id}`],
          ['DELETE', `/api/${table}/${id}`],
          ['POST', `/api/${table}/${id}/move`],
        ] as const,
    ),
    ['PATCH', `/api/segments/${id}`],
    ['GET', `/api/segments/${id}/preview`],
    ['POST', `/api/segments/${id}/video-model`],
    ['POST', `/api/lines/${id}/recordings`],
    ['POST', `/api/segments/${id}/selection`],
    ['POST', `/api/lines/${id}/selection`],
    ['POST', `/api/jobs/${id}/accept-changes`],
    ['POST', '/api/home/dismissals'],
    ['GET', `/api/episodes/${id}/progress`],
    ['GET', `/api/works/${id}/jobs`],
    ['GET', `/api/shots/${id}/jobs`],
    ['POST', `/api/shots/${id}/speech`],
    ['POST', `/api/segments/${id}/videos`],
    ['GET', `/api/jobs/${id}`],
    ['GET', `/api/jobs/${id}/clues`],
    ['POST', `/api/jobs/${id}/cancel`],
    ['POST', `/api/jobs/${id}/retry-download`],
    ['POST', `/api/jobs/${id}/resolve`],
    ['GET', `/api/jobs/${id}/received/${id}`],
    ['POST', `/api/jobs/${id}/received`],
    ['POST', `/api/jobs/${id}/stop-waiting`],
    ['POST', `/api/jobs/${id}/resume`],
    ['GET', `/api/works/${id}/scripts`],
    ['POST', `/api/works/${id}/scripts`],
    ['POST', `/api/works/${id}/scripts/file`],
    ['POST', `/api/works/${id}/breakdowns`],
    ['GET', `/api/scripts/${id}`],
    ['GET', `/api/script-episodes/${id}`],
    ['GET', `/api/breakdowns/${id}`],
    ['PATCH', `/api/breakdowns/${id}`],
    ['POST', `/api/breakdowns/${id}/revert`],
    ['POST', `/api/breakdowns/${id}/confirm`],
    ['GET', '/api/voices'],
    ['GET', '/api/video-models'],
    ['PATCH', '/api/video-default'],
    ['POST', `/api/providers/${id}/test`],
    ['GET', '/api/model-settings'],
    ['POST', '/api/providers'],
    ['POST', `/api/providers/${id}/models`],
    ['POST', `/api/text-models/${id}/test`],
    ['PATCH', '/api/purposes/split_script'],
    ['PATCH', '/api/purposes/look_image'],
    ['PATCH', '/api/purposes/location_image'],
    ...['looks', 'locations'].flatMap(
      (table) =>
        [
          ['GET', `/api/${table}/${id}/image-generation`],
          ['POST', `/api/${table}/${id}/image-prompts`],
          ['POST', `/api/${table}/${id}/generated-images`],
          ['POST', `/api/${table}/${id}/recolored-images`],
          ['POST', `/api/${table}/${id}/chosen-images`],
        ] as const,
    ),
    ['GET', `/api/providers/${id}`],
    ...['providers', 'text-models'].flatMap(
      (table) =>
        [
          ['PATCH', `/api/${table}/${id}`],
          ['DELETE', `/api/${table}/${id}`],
          ['POST', `/api/${table}/${id}/disable`],
          ['POST', `/api/${table}/${id}/restore`],
        ] as const,
    ),
    ['GET', `/api/media/${id}`],
    ['GET', '/api/added-without-any-config'],
    ['GET', '/api/unknown'],
    ['POST', '/not-an-api'],
  ] as const;
  for (const [method, url] of checks) {
    const response = await studio.app.inject({ method, url, headers: { origin: ORIGIN } });
    expect([method, url, response.statusCode]).toEqual([method, url, 401]);
    expect(response.json().error).toBe('not_signed_in');
  }
});

test('伪造或篡改的会话 Cookie 不能通过', async () => {
  const member = await studio.signedIn('tamper', 'member');
  const real = member.cookies.get('studio') ?? '';
  for (const value of ['anything', real.slice(0, -4), `x${real}`]) {
    const response = await studio.app.inject({ url: '/api/works', cookies: { studio: value } });
    expect(response.statusCode).toBe(401);
  }
});

test('写操作的来源不对或缺失时被拒绝，登录也一样', async () => {
  const admin = await studio.signedIn('origin-admin', 'admin');
  const work = { name: '跨站', aspectRatio: '9:16', styleType: 'anime', styleDescription: '' };
  const cookies = Object.fromEntries(admin.cookies);

  for (const headers of [{}, { origin: 'null' }, { origin: 'https://evil.example' }]) {
    for (const url of ['/api/works', '/api/session']) {
      const response = await studio.app.inject({
        method: 'POST',
        url,
        headers,
        cookies,
        payload: work,
      });
      expect(response.statusCode).toBe(403);
      expect(response.json().error).toBe('bad_origin');
      // 用 localhost 或别的端口打开的人，要知道该换成哪个地址。
      expect(response.json().message).toContain(`请改用 ${ORIGIN} 打开`);
    }
  }
  expect((await admin.send('GET', '/api/works')).json()).toEqual([]);
});

test('表单和纯文本格式的写操作被拒绝', async () => {
  const admin = await studio.signedIn('content-type-admin', 'admin');
  for (const type of ['text/plain', 'application/x-www-form-urlencoded']) {
    const response = await studio.app.inject({
      method: 'POST',
      url: '/api/works',
      headers: { origin: ORIGIN, 'content-type': type },
      cookies: Object.fromEntries(admin.cookies),
      payload: '{}',
    });
    expect(response.statusCode).toBe(415);
  }
});

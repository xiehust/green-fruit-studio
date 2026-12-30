import type { FastifyRequest } from 'fastify';
import ipaddr from 'ipaddr.js';

/** 指向本机的几种写法，端口不限。 */
const LOOPBACK_HOST = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/;
const isOwnHost = (host: string | undefined): host is string =>
  host !== undefined && LOOPBACK_HOST.test(host);

/**
 * 这个请求是不是 studio 自己的页面发出的。
 *
 * 经 https 反向代理对外提供时，来源必须和设置的地址一字不差。只在本机用时，来源要和这次请求自己的地址
 * （Host）完全一样，所以经 SSH 转发换了端口也不用设置：别的网站、本机别的端口上的网页，来源都和这里的地址
 * 不同。地址还必须是本机的写法：别人的域名可以临时指回 127.0.0.1（DNS 重新绑定），那时来源和 Host 是一样
 * 的，但都是别人的域名。
 */
export function isFromOwnPage(
  { origin, host }: { origin?: string | undefined; host?: string | undefined },
  appOrigin: string,
): boolean {
  if (appOrigin.startsWith('https:')) return origin === appOrigin;
  return isOwnHost(host) && origin === `http://${host}`;
}

/**
 * 反向代理和“把本机的网页开给别人”的工具会加的。SSH 转发不加。有的代理什么都不加，这里认不出来，所以说明里写着不要
 * 这样开给别人。
 */
const FORWARDED = [
  'forwarded',
  'via',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
];

/**
 * 不用登录时，读和写的每一个请求都先过这里（ADR 0026）。返回为什么不行，可以就返回 null。
 *
 * 要登录时，别的网站能让浏览器发请求过来，但是带不上登录，什么也读不到。不用登录就没有这一层了，所以：
 * - 只认从本机连过来的，而且没有经过转发。
 * - 打开的地址只认本机的写法，挡住别人的域名指回本机：那时浏览器会当成同一个网站，读得到内容。
 * - 只认 studio 自己的页面发的。别的网站，包括本机别的端口上的，不能把这里的图片和接口嵌进去，也不能借它让
 *   studio 做事。人从别处点链接过来可以，但只能打开网页，网页的文件里没有数据。
 */
export function whyNotLocal(request: FastifyRequest): string | null {
  const { headers, socket } = request;
  if (!isLoopback(socket.remoteAddress)) return '只有这台电脑自己能打开';
  if (FORWARDED.some((name) => headers[name] !== undefined)) {
    return '网页不用登录时，不能经过反向代理之类的转发打开。要给别的电脑用，请改成要登录';
  }
  if (!isOwnHost(headers.host)) return '打开的地址不对';
  const site = headers['sec-fetch-site'];
  if (site === 'same-origin') return null;
  if (site === 'none' && !isPreloadedByOthers(request)) return null;
  if (site !== undefined) return isOpeningPage(request) ? null : FROM_OTHER_SITE;
  // 没有这一项的不是浏览器，或者是很旧的浏览器。旧的浏览器说得出从哪里来时照样核对；它不说的，跨站时
  // 也读不到内容，因为这里从不允许别的网站读。
  const from = [headers.origin, headers.referer].filter((value) => value !== undefined);
  return from.every((value) => originOf(value) === `http://${headers.host}`)
    ? null
    : FROM_OTHER_SITE;
}

/**
 * 别的网站可以让浏览器先把这里的内容读好（speculation rules），那时写的也是 none，和人自己输入网址一样。对方看不到
 * 读到了什么，但不能让它想读就读。预加载的写着 Sec-Purpose，从别处来的写着 Referer。
 */
const isPreloadedByOthers = ({ headers }: FastifyRequest): boolean =>
  headers['sec-purpose'] !== undefined ||
  (headers.referer !== undefined && originOf(headers.referer) !== `http://${headers.host}`);

const FROM_OTHER_SITE = '这个请求是从别的网站发来的，没有执行';

/** 从别处点链接打开网页，不是读接口，也不是嵌在别的网页里。 */
const isOpeningPage = ({ method, headers, routeOptions }: FastifyRequest): boolean =>
  method === 'GET' &&
  routeOptions.url === '/*' &&
  headers['sec-fetch-mode'] === 'navigate' &&
  headers['sec-fetch-dest'] === 'document';

const isLoopback = (address: string | undefined): boolean =>
  address !== undefined &&
  ipaddr.isValid(address) &&
  ipaddr.process(address).range() === 'loopback';

const originOf = (url: string): string | null => (URL.canParse(url) ? new URL(url).origin : null);

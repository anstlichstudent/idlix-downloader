const uuid = '[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}';
const info = new RegExp(`^/api/watch/play-info/(movie|episode)/${uuid}$`, 'i');
const session = /^\/api\/watch\/session\/(claim|redeem|refresh-claim)$/;

export function validOrigin(origin) {
  return typeof origin === 'string' && /^https:\/\/(?:[a-z0-9-]+\.)*idlixku\.com$/.test(origin);
}

export function validItem(item) {
  return validOrigin(item?.origin) && ['movie','episode'].includes(item.apiType)
    && item.contentType === item.apiType && [720,1080].includes(item.quality)
    && new RegExp(`^${uuid}$`, 'i').test(item.contentId);
}

export function validRequest(item, msg) {
  if (!validItem(item) || msg.origin !== item.origin || typeof msg.path !== 'string') return false;
  if (msg.method === 'GET') return info.test(msg.path)
    && msg.path === `/api/watch/play-info/${item.apiType}/${item.contentId}`;
  return msg.method === 'POST' && session.test(msg.path);
}

const popup = new Set(['GET_STATE','ENQUEUE','CANCEL','RETRY','REMOVE']);
const engine = new Set(['SAVE_FILE','JOB_UPDATE','JOB_ERROR','JOB_CANCELED','API_FETCH']);
export function allowedSender(base, url, type) {
  return (url === base+'src/popup/popup.html' && popup.has(type))
    || (url === base+'src/offscreen/offscreen.html' && engine.has(type));
}

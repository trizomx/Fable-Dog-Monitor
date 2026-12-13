import { createHmac } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const PATH = '/api/plugins/theme-sync/refresh';

export async function notifyThemeSync({url, token, build, request=fetch, sleep=delay, now=Date.now}) {
  if (!url && !token) return 'not configured';
  const dest = new URL(url);
  const match = /^([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(token ?? '');
  const buildText = String(build);
  if (dest.protocol !== 'https:' || dest.username || dest.password || dest.pathname !== PATH ||
      dest.search || dest.hash || !match || !/^[1-9]\d{0,14}$/.test(buildText)) {
    throw new Error('Invalid theme sync webhook configuration');
  }

  const [,id,secret] = match;
  for (let attempt=0; attempt<4; attempt++) {
    const timestamp = String(Math.floor(now()/1000));
    const signature = createHmac('sha256',Buffer.from(secret,'hex'))
      .update(['fable/theme-sync/webhook/v1','POST',PATH,id,timestamp,buildText].join('\n')).digest('hex');
    let response;
    try {
      response = await request(dest,{method:'POST',redirect:'error',signal:AbortSignal.timeout(17_000),
        headers:{'X-Theme-Sync-Key-Id':id,'X-Theme-Sync-Timestamp':timestamp,
          'X-Theme-Sync-Build':buildText,'X-Theme-Sync-Signature':signature}});
      await response.body?.cancel();
    } catch {
      // Retry transient transport failures without printing the endpoint or headers.
    }
    if (response?.ok) return 'accepted';
    if (response && ![409,429,500,502,503,504].includes(response.status)) {
      throw new Error('Theme sync webhook returned HTTP ' + response.status);
    }
    if (attempt<3) await sleep(2_000 * (attempt+1));
  }
  throw new Error('Theme sync webhook unavailable; scheduled sync will retry');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await notifyThemeSync({url:process.env.THEME_SYNC_WEBHOOK_URL,
      token:process.env.THEME_SYNC_WEBHOOK_KEY,build:process.env.THEME_SYNC_BUILD});
    console.log('Theme sync webhook: ' + result);
  } catch {
    console.error('Theme sync webhook did not complete. Check the URL and key; polling remains available.');
    process.exitCode=1;
  }
}

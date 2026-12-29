import type { VercelRequest, VercelResponse } from '@vercel/node';
import yts from 'yt-search';

interface ResolvedTrack {
  videoId: string;
  title: string;
  author: string;
  duration: string;
  seconds: number;
  thumbnail: string;
  source: 'spotify';
  spotifyUrl?: string;
}

function parseSpotifyUrl(raw: string): { type: 'track' | 'playlist' | 'album'; id: string } | null {
  try {
    const url = new URL(raw);
    if (!url.hostname.includes('spotify.com')) return null;
    const match = url.pathname.match(/\/(track|playlist|album)\/([a-zA-Z0-9]+)/);
    if (!match) return null;
    return { type: match[1] as 'track' | 'playlist' | 'album', id: match[2] };
  } catch {
    return null;
  }
}

async function resolveQueryToYouTube(query: string, coverArt?: string, spotifyUrl?: string): Promise<ResolvedTrack | null> {
  const search = await yts(`${query} official audio`);
  const top = search.videos?.[0];
  if (!top) return null;
  return {
    videoId: top.videoId,
    title: top.title,
    author: top.author?.name || 'Spotify Match',
    duration: top.duration?.timestamp || '0:00',
    seconds: top.seconds || 0,
    thumbnail: coverArt || top.thumbnail || `https://i.ytimg.com/vi/${top.videoId}/hqdefault.jpg`,
    source: 'spotify',
    spotifyUrl,
  };
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
  if (!rawUrl) {
    return res.status(400).json({ error: 'Missing url parameter' });
  }

  const parsed = parseSpotifyUrl(rawUrl);
  if (!parsed) {
    return res.status(400).json({ error: 'Invalid Spotify track, album, or playlist URL' });
  }

  try {
    // Use Spotify embed page which contains structured __NEXT_DATA__ without needing OAuth
    const embedUrl = `https://open.spotify.com/embed/${parsed.type}/${parsed.id}`;
    const pageResp = await fetch(embedUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36',
      },
    });
    const html = await pageResp.text();

    const nextDataMatch = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
    const trackQueries: Array<{ query: string; cover?: string }> = [];

    if (nextDataMatch?.[1]) {
      try {
        const json = JSON.parse(nextDataMatch[1]);
        const entity = json?.props?.pageProps?.state?.data?.entity;
        const cover = entity?.coverArt?.sources?.[0]?.url;

        if (parsed.type === 'track' && entity?.name) {
          const artists = (entity.artists || []).map((a: { name: string }) => a.name).join(' ');
          trackQueries.push({ query: `${entity.name} ${artists}`.trim(), cover });
        } else if (Array.isArray(entity?.trackList)) {
          for (const t of entity.trackList.slice(0, 10)) {
            const title = t.title || t.name;
            const subtitle = t.subtitle || '';
            if (title) {
              trackQueries.push({ query: `${title} ${subtitle}`.trim(), cover });
            }
          }
        }
      } catch {
        // Fallback to oEmbed below
      }
    }

    if (trackQueries.length === 0) {
      const oembedResp = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(rawUrl)}`);
      if (oembedResp.ok) {
        const oembed = (await oembedResp.json()) as { title?: string; thumbnail_url?: string };
        if (oembed.title) {
          trackQueries.push({ query: oembed.title, cover: oembed.thumbnail_url });
        }
      }
    }

    if (trackQueries.length === 0) {
      return res.status(404).json({ error: 'Could not extract tracks from that Spotify link' });
    }

    const resolved: ResolvedTrack[] = [];
    for (const item of trackQueries.slice(0, 10)) {
      const match = await resolveQueryToYouTube(item.query, item.cover, rawUrl);
      if (match) resolved.push(match);
    }

    return res.status(200).json({ results: resolved });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Spotify resolve failed';
    return res.status(500).json({ error: message });
  }
}

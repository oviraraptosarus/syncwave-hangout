import type { VercelRequest, VercelResponse } from '@vercel/node';
import yts from 'yt-search';

function extractVideoId(input: string): string | null {
  try {
    const url = new URL(input);
    if (url.hostname.includes('youtu.be')) {
      return url.pathname.slice(1).split('/')[0] || null;
    }
    if (url.hostname.includes('youtube.com')) {
      if (url.searchParams.get('v')) return url.searchParams.get('v');
      const shortsMatch = url.pathname.match(/\/shorts\/([a-zA-Z0-9_-]{11})/);
      if (shortsMatch) return shortsMatch[1];
    }
  } catch {
    if (/^[a-zA-Z0-9_-]{11}$/.test(input.trim())) return input.trim();
  }
  return null;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (!q) {
    return res.status(400).json({ error: 'Missing query parameter q' });
  }

  try {
    const directId = extractVideoId(q);
    if (directId) {
      const video = await yts({ videoId: directId });
      return res.status(200).json({
        results: [
          {
            videoId: video.videoId,
            title: video.title,
            author: video.author?.name || 'YouTube',
            duration: video.duration?.timestamp || '0:00',
            seconds: video.seconds || 0,
            thumbnail: video.thumbnail || `https://i.ytimg.com/vi/${video.videoId}/hqdefault.jpg`,
            source: 'youtube',
          },
        ],
      });
    }

    const result = await yts(q);
    const videos = (result.videos || []).slice(0, 8).map((v) => ({
      videoId: v.videoId,
      title: v.title,
      author: v.author?.name || 'YouTube',
      duration: v.duration?.timestamp || '0:00',
      seconds: v.seconds || 0,
      thumbnail: v.thumbnail || `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
      source: 'youtube',
    }));

    return res.status(200).json({ results: videos });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'YouTube search failed';
    return res.status(500).json({ error: message });
  }
}

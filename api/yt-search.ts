import type { VercelRequest, VercelResponse } from '@vercel/node';
import { extractVideoId, getYouTubeById, searchYouTube } from './_yt.js';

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
      const video = await getYouTubeById(directId);
      return res.status(200).json({ results: [video] });
    }

    const videos = await searchYouTube(q, 8);
    return res.status(200).json({ results: videos });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'YouTube search failed';
    return res.status(500).json({ error: message });
  }
}

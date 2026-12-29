export interface YTVideoResult {
  videoId: string;
  title: string;
  author: string;
  duration: string;
  seconds: number;
  thumbnail: string;
  source: 'youtube' | 'spotify';
  spotifyUrl?: string;
}

export function extractVideoId(input: string): string | null {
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

function parseDurationToSeconds(text: string): number {
  const parts = text.split(':').map((p) => Number(p));
  if (parts.some((n) => Number.isNaN(n))) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

export async function getYouTubeById(videoId: string): Promise<YTVideoResult> {
  const oembedUrl = `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`;
  const resp = await fetch(oembedUrl);
  if (resp.ok) {
    const data = (await resp.json()) as { title?: string; author_name?: string; thumbnail_url?: string };
    return {
      videoId,
      title: data.title || 'YouTube Video',
      author: data.author_name || 'YouTube',
      duration: '0:00',
      seconds: 0,
      thumbnail: data.thumbnail_url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      source: 'youtube',
    };
  }
  return {
    videoId,
    title: `YouTube (${videoId})`,
    author: 'YouTube',
    duration: '0:00',
    seconds: 0,
    thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    source: 'youtube',
  };
}

export async function searchYouTube(query: string, limit = 8): Promise<YTVideoResult[]> {
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&hl=en&gl=US`;
  const resp = await fetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9',
    },
  });

  if (!resp.ok) {
    throw new Error(`YouTube returned HTTP ${resp.status}`);
  }

  const html = await resp.text();
  const match = html.match(/var ytInitialData = (\{[\s\S]*?\});<\/script>/);
  if (!match?.[1]) {
    throw new Error('Could not parse YouTube search data');
  }

  const data = JSON.parse(match[1]);
  const sections =
    data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];

  const results: YTVideoResult[] = [];
  for (const section of sections) {
    const items = section?.itemSectionRenderer?.contents || [];
    for (const item of items) {
      const v = item?.videoRenderer;
      if (!v?.videoId) continue;

      const title =
        v.title?.runs?.map((r: { text?: string }) => r.text).join('') ||
        v.title?.simpleText ||
        'Untitled';
      const author =
        v.ownerText?.runs?.[0]?.text || v.longBylineText?.runs?.[0]?.text || 'YouTube';
      const duration = v.lengthText?.simpleText || '0:00';
      const thumbnail =
        v.thumbnail?.thumbnails?.[v.thumbnail.thumbnails.length - 1]?.url ||
        `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`;

      results.push({
        videoId: v.videoId,
        title,
        author,
        duration,
        seconds: parseDurationToSeconds(duration),
        thumbnail,
        source: 'youtube',
      });

      if (results.length >= limit) return results;
    }
  }

  return results;
}

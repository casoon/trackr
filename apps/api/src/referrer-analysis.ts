export type ReferrerType = 'search' | 'social' | 'direct' | 'other';

export interface CategorizedReferrer {
  source: string;
  type: ReferrerType;
  visitors: number;
}

const searchEngines = [
  'google',
  'bing',
  'yahoo',
  'duckduckgo',
  'baidu',
  'yandex',
  'ecosia'
];

const socialMedia = [
  'facebook',
  'twitter',
  'linkedin',
  'instagram',
  'reddit',
  'tiktok',
  'pinterest',
  'youtube',
  'snapchat',
  'whatsapp',
  'telegram'
];

export function categorizeReferrer(referrer: string | null): ReferrerType {
  if (!referrer || referrer === 'direct') return 'direct';
  
  const lower = referrer.toLowerCase();
  
  if (searchEngines.some(engine => lower.includes(engine))) {
    return 'search';
  }
  
  if (socialMedia.some(social => lower.includes(social))) {
    return 'social';
  }
  
  return 'other';
}

export function extractDomain(url: string): string {
  try {
    const hostname = new URL(url).hostname;
    return hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

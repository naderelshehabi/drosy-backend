import type { ConfigChannel, ConfigPlatform } from '../schemas/config';

interface BaseSelectorInput {
  environment: string;
  schemaVersion: number;
  platform: ConfigPlatform;
  channel: ConfigChannel;
}

interface KvKeyInput extends BaseSelectorInput {
  configVersion?: string;
}

export type ConfigCacheHeaders = Record<string, string> & {
  'Cache-Control': string;
  ETag?: string;
};

export function buildKvKey(input: KvKeyInput): string {
  const { environment, schemaVersion, platform, channel, configVersion } = input;
  const suffix = configVersion ?? 'current';
  return `config:${environment}:${schemaVersion}:${platform}:${channel}:${suffix}`;
}

export async function buildEtag(payloadJson: string): Promise<string> {
  const encoded = new TextEncoder().encode(payloadJson);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  const bytes = new Uint8Array(digest);

  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function formatEtagHeader(etag: string): string {
  return `"${etag}"`;
}

export function buildCacheHeaders(isExactVersion: boolean, etag?: string): ConfigCacheHeaders {
  return {
    'Cache-Control': isExactVersion
      ? 'public, max-age=31536000, immutable'
      : 'public, max-age=60, stale-while-revalidate=300',
    ...(etag ? { ETag: formatEtagHeader(etag) } : {}),
  };
}

export function matchesEtag(ifNoneMatch: string | undefined, etag: string): boolean {
  if (!ifNoneMatch) {
    return false;
  }

  const expected = formatEtagHeader(etag);

  return ifNoneMatch
    .split(',')
    .map((value) => value.trim())
    .some((value) => value === expected || value === etag || value === `W/${expected}`);
}
import { createHash, createHmac } from 'crypto';
import fs from 'fs';
import path from 'path';
import { env } from './env';

export interface StoredMedia {
  provider: 'local' | 's3';
  storageKey: string;
  url: string;
  bytes: number;
  contentType: string;
  sha256: string;
}

export interface MediaStorage {
  readonly provider: 'local' | 's3';
  put(key: string, bytes: Buffer, contentType: string, fallbackBaseUrl: string): Promise<StoredMedia>;
  remove(key: string): Promise<void>;
}

export function localUploadDir(): string {
  return env.uploadDir || path.resolve(__dirname, '../../uploads');
}

export class LocalDiskStorage implements MediaStorage {
  readonly provider = 'local' as const;

  async put(key: string, bytes: Buffer, contentType: string, fallbackBaseUrl: string): Promise<StoredMedia> {
    const dir = localUploadDir();
    await fs.promises.mkdir(dir, { recursive: true });
    const safeKey = path.basename(key);
    await fs.promises.writeFile(path.join(dir, safeKey), bytes, { mode: 0o644 });
    const base = (env.mediaBaseUrl || fallbackBaseUrl).replace(/\/$/, '');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    return {
      provider: 'local',
      storageKey: safeKey,
      url: `${base}/media/${safeKey}`,
      bytes: bytes.length,
      contentType,
      sha256,
    };
  }

  async remove(key: string): Promise<void> {
    const safeKey = path.basename(key);
    await fs.promises.unlink(path.join(localUploadDir(), safeKey)).catch(() => {});
  }
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

/**
 * Minimal AWS SigV4 S3-compatible object storage adapter (works with AWS S3,
 * Cloudflare R2, MinIO, GCS XML API) without extra dependencies.
 */
export class S3CompatibleStorage implements MediaStorage {
  readonly provider = 's3' as const;

  private endpoint(): URL {
    if (!env.s3Bucket || !env.s3AccessKeyId || !env.s3SecretAccessKey) {
      throw Object.assign(new Error('S3 object storage is not configured'), { status: 503 });
    }
    const raw = env.s3Endpoint || `https://${env.s3Bucket}.s3.${env.s3Region}.amazonaws.com`;
    return new URL(raw);
  }

  private signedHeaders(method: string, url: URL, contentType: string | undefined, payloadHash: string): Record<string, string> {
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const headers: Record<string, string> = {
      host: url.host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
    };
    if (contentType) headers['content-type'] = contentType;
    const sortedKeys = Object.keys(headers).sort();
    const canonicalHeaders = sortedKeys.map(k => `${k}:${headers[k]}\n`).join('');
    const signedHeadersList = sortedKeys.join(';');
    const canonicalRequest = [method, url.pathname, url.searchParams.toString(), canonicalHeaders, signedHeadersList, payloadHash].join('\n');
    const credentialScope = `${dateStamp}/${env.s3Region}/s3/aws4_request`;
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, sha256Hex(canonicalRequest)].join('\n');
    const kDate = hmacSha256(`AWS4${env.s3SecretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, env.s3Region);
    const kService = hmacSha256(kRegion, 's3');
    const kSigning = hmacSha256(kService, 'aws4_request');
    const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex');
    return {
      ...headers,
      Authorization: `AWS4-HMAC-SHA256 Credential=${env.s3AccessKeyId}/${credentialScope}, SignedHeaders=${signedHeadersList}, Signature=${signature}`,
    };
  }

  private objectUrl(key: string): URL {
    const base = this.endpoint();
    const safeKey = key.replace(/^\/+/, '');
    const usesPathStyle = Boolean(env.s3Endpoint);
    base.pathname = usesPathStyle ? `/${env.s3Bucket}/${safeKey}` : `/${safeKey}`;
    return base;
  }

  async put(key: string, bytes: Buffer, contentType: string): Promise<StoredMedia> {
    const url = this.objectUrl(key);
    const sha256 = sha256Hex(bytes);
    const res = await fetch(url, {
      method: 'PUT',
      headers: this.signedHeaders('PUT', url, contentType, sha256),
      body: new Uint8Array(bytes),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      throw Object.assign(new Error('Object storage upload failed'), { status: 502 });
    }
    const publicBase = env.mediaBaseUrl ? env.mediaBaseUrl.replace(/\/$/, '') : url.origin;
    const publicUrl = env.mediaBaseUrl ? `${publicBase}/${path.basename(key)}` : url.toString();
    return {
      provider: 's3',
      storageKey: key,
      url: publicUrl,
      bytes: bytes.length,
      contentType,
      sha256,
    };
  }

  async remove(key: string): Promise<void> {
    const url = this.objectUrl(key);
    await fetch(url, {
      method: 'DELETE',
      headers: this.signedHeaders('DELETE', url, undefined, sha256Hex('')),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => {});
  }
}

export function getMediaStorage(): MediaStorage {
  if (env.storageProvider === 's3' && env.s3Bucket && env.s3AccessKeyId && env.s3SecretAccessKey) {
    return new S3CompatibleStorage();
  }
  return new LocalDiskStorage();
}

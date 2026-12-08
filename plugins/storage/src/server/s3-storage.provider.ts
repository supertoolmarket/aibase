import { Logger, Injectable } from '@nestjs/common';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { BusinessException } from '@supertoolmarket/admin-common';
import type { StorageAdapter, StorageBinaryRef, StorageSaveInput } from './storage.adapter.js';

export interface S3Config {
  bucket?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  endpoint?: string;
  region?: string;
  forcePathStyle?: boolean;
}

@Injectable()
export class S3StorageAdapter implements StorageAdapter {
  readonly driver = 's3' as const;
  private readonly logger = new Logger(S3StorageAdapter.name);
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config?: S3Config) {
    const bucket = config?.bucket || process.env['S3_BUCKET'];
    const accessKeyId = config?.accessKeyId || process.env['S3_ACCESS_KEY_ID'];
    const secretAccessKey = config?.secretAccessKey || process.env['S3_SECRET_ACCESS_KEY'];
    if (!bucket || !accessKeyId || !secretAccessKey) {
      throw new Error('STORAGE_DRIVER=s3 但缺少 S3_BUCKET / S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY');
    }
    this.bucket = bucket;
    this.client = new S3Client({
      endpoint: config?.endpoint || process.env['S3_ENDPOINT'] || undefined,
      region: config?.region || process.env['S3_REGION'] || 'us-east-1',
      credentials: { accessKeyId, secretAccessKey },
      forcePathStyle: config?.forcePathStyle ?? (process.env['S3_FORCE_PATH_STYLE'] !== 'false'),
    });
    this.logger.log(`S3 驱动就绪：bucket=${this.bucket} endpoint=${config?.endpoint || process.env['S3_ENDPOINT'] || '(aws)'}`);
  }

  private key(ref: { tenantId: string; bucket: string; objectKey: string }): string {
    return `${ref.tenantId}/${ref.bucket}/${ref.objectKey}`;
  }

  async save(input: StorageSaveInput): Promise<{ data: Buffer | null }> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: this.key(input),
        Body: input.buffer,
        ContentType: input.contentType ?? undefined,
      }),
    );
    return { data: null };
  }

  async load(ref: StorageBinaryRef): Promise<Buffer> {
    const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: this.key(ref) }));
    const body = res.Body as { transformToByteArray?: () => Promise<Uint8Array> } | undefined;
    if (!body?.transformToByteArray) {
      throw new BusinessException('NOT_FOUND', '对象内容不存在', 404);
    }
    return Buffer.from(await body.transformToByteArray());
  }

  async remove(ref: StorageBinaryRef): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: this.key(ref) }));
  }

  async presign(ref: StorageBinaryRef, op: 'get' | 'put' = 'get', expiresInSec = 3600): Promise<string | null> {
    const command =
      op === 'put'
        ? new PutObjectCommand({
            Bucket: this.bucket,
            Key: this.key(ref),
            ContentType: ref.contentType ?? undefined,
          })
        : new GetObjectCommand({ Bucket: this.bucket, Key: this.key(ref) });
    return getSignedUrl(this.client, command, { expiresIn: expiresInSec });
  }
}

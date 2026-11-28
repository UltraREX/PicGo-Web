import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, open, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { addAbortSignal } from 'node:stream';
import type { Multipart, MultipartFile } from '@fastify/multipart';
import type { FastifyBaseLogger } from 'fastify';
import { imageSizeFromFile } from 'image-size/fromFile';
import type { ImageUploader, UploadInput, UploadedObject } from '../adapters/picgo.js';
import type { UploadConfig } from '../config.js';
import type { SerialQueue } from './serial-queue.js';
import type { StorageConfigStore } from './storage.js';

export interface UploadDependencies {
  database: DatabaseSync;
  queue: SerialQueue;
  uploader: ImageUploader;
  storage: StorageConfigStore;
  config: UploadConfig;
}

interface UploadContext {
  requestId: string;
  log: FastifyBaseLogger;
  signal: AbortSignal;
  isComplete: () => boolean;
}

interface TemporaryFile {
  path: string;
  size: number;
}

interface StagedImage {
  temporary: TemporaryFile;
  id: string;
  originalName: string;
  input: UploadInput;
  sha256: string;
  width: number;
  height: number;
}

interface UploadFailure {
  success: false;
  originalName: string;
  code: string;
  message: string;
  requestId?: string;
}

interface UploadSuccess {
  success: true;
  id: string;
  fileName: string;
  url: string;
  markdown: string;
  html: string;
  size: number;
  width: number;
  height: number;
  mimeType: string;
}

type UploadResult = UploadFailure | UploadSuccess;

export class UploadRequestError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) {
    super(message);
  }
}

const maxActiveBatches = 8;
const formats = {
  png: { extension: 'png', mimeType: 'image/png' },
  jpg: { extension: 'jpg', mimeType: 'image/jpeg' },
  webp: { extension: 'webp', mimeType: 'image/webp' },
  gif: { extension: 'gif', mimeType: 'image/gif' },
} as const;
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function detectImageType(header: Buffer): keyof typeof formats | undefined {
  if (header.subarray(0, 8).equals(pngSignature)) return 'png';
  if (header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) return 'jpg';
  if (header.toString('latin1', 0, 6) === 'GIF87a' || header.toString('latin1', 0, 6) === 'GIF89a') return 'gif';
  if (header.toString('latin1', 0, 4) === 'RIFF' && header.toString('latin1', 8, 12) === 'WEBP') return 'webp';
}

function cancelled() {
  return new UploadRequestError(400, 'UPLOAD_INTERRUPTED', 'The upload was interrupted');
}

function fileFailure(originalName: string, code: string, message: string, requestId?: string): UploadFailure {
  return { success: false, originalName, code, message, ...(requestId ? { requestId } : {}) };
}

async function readDimensions(file: TemporaryFile, type: keyof typeof formats, signal: AbortSignal) {
  try {
    return await imageSizeFromFile(file.path);
  } catch (error) {
    if (error instanceof Error && 'code' in error) throw error;
    if (type !== 'jpg' || file.size <= 512 * 1024) return undefined;
  }

  // JPEG metadata can put the frame marker outside the library's header read.
  const handle = await open(file.path, 'r');
  const page = Buffer.allocUnsafe(64 * 1024);
  let pageStart = -1;
  let pageEnd = -1;
  let position = 2;
  try {
    while (position + 9 <= file.size) {
      if (position + 9 > pageEnd) {
        if (signal.aborted) throw cancelled();
        const { bytesRead } = await handle.read(page, 0, page.length, position);
        if (bytesRead < 9) return undefined;
        pageStart = position;
        pageEnd = position + bytesRead;
      }
      const index = position - pageStart;
      const marker = page[index + 1];
      if (page[index] !== 0xff || marker === 0 || marker === 0xd9 || marker === 0xda) return undefined;
      if (marker === 0xff) {
        position += 1;
        continue;
      }
      const length = page.readUInt16BE(index + 2);
      if (length < 2 || position + 2 + length > file.size) return undefined;
      // The size-bearing Start of Frame markers exclude DHT, JPG and DAC.
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        if (length < 8) return undefined;
        return { type, height: page.readUInt16BE(index + 5), width: page.readUInt16BE(index + 7) };
      }
      position += 2 + length;
    }
  } finally {
    await handle.close();
  }
}

function formatLinks(input: string) {
  const parsed = new URL(input);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('Invalid image URL');
  const url = parsed.href;
  const markdownUrl = url.replace(/[()\\]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  const htmlUrl = url.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return { url, markdown: `![](${markdownUrl})`, html: `<img src="${htmlUrl}" alt="">` };
}

export function createUploadService({ database, queue, uploader, storage, config }: UploadDependencies) {
  let activeBatches = 0;
  let reservedBytes = 0;
  const insertImage = database.prepare(`
    INSERT INTO images (id, original_name, file_name, url, uploader, bucket, object_key, mime_type, size, width, height, sha256)
    VALUES (?, ?, ?, ?, 'tcyun', ?, ?, ?, ?, ?, ?, ?)
  `);

  async function stageImage(
    part: MultipartFile,
    temporary: TemporaryFile,
    id: string,
    originalName: string,
    signal: AbortSignal,
    reserve: (bytes: number) => void,
  ): Promise<StagedImage | UploadFailure> {
    const file = await open(temporary.path, 'wx', 0o600);
    const hash = createHash('sha256');
    const header = Buffer.alloc(12);
    try {
      for await (const bytes of addAbortSignal(signal, part.file)) {
        const chunk: Buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
        if (temporary.size + chunk.length > config.maxFileBytes) {
          throw new UploadRequestError(413, 'UPLOAD_FILE_TOO_LARGE', 'An uploaded file exceeds the size limit');
        }
        reserve(chunk.length);
        if (temporary.size < header.length) {
          chunk.copy(header, temporary.size, 0, Math.min(chunk.length, header.length - temporary.size));
        }
        temporary.size += chunk.length;
        hash.update(chunk);
        let offset = 0;
        while (offset < chunk.length) {
          const { bytesWritten } = await file.write(chunk, offset, chunk.length - offset);
          if (bytesWritten === 0) throw new Error('Could not write temporary upload');
          offset += bytesWritten;
        }
      }
      if (part.file.truncated) {
        throw new UploadRequestError(413, 'UPLOAD_FILE_TOO_LARGE', 'An uploaded file exceeds the size limit');
      }
    } finally {
      await file.close();
    }

    const type = detectImageType(header.subarray(0, Math.min(temporary.size, header.length)));
    const dimensions = type && await readDimensions(temporary, type, signal);
    if (!type || !dimensions || dimensions.type !== type || dimensions.width < 1 || dimensions.height < 1) {
      return fileFailure(originalName, 'INVALID_IMAGE', 'Only valid PNG, JPEG, WebP and GIF images are accepted');
    }
    const { width, height } = dimensions;
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width > config.maxPixels / height) {
      return fileFailure(originalName, 'IMAGE_PIXEL_LIMIT', 'The image exceeds the pixel limit');
    }

    const format = formats[type];
    const fileName = `${id}.${format.extension}`;
    const filePath = join(dirname(temporary.path), fileName);
    await rename(temporary.path, filePath);
    temporary.path = filePath;
    return {
      temporary, id, originalName, input: { filePath, fileName, mimeType: format.mimeType },
      sha256: hash.digest('hex'), width, height,
    };
  }

  async function upload(parts: AsyncIterable<Multipart>, context: UploadContext) {
    const { signal, log, requestId, isComplete } = context;
    if (activeBatches >= maxActiveBatches) {
      throw new UploadRequestError(429, 'UPLOAD_BUSY', 'Too many upload batches are active');
    }
    activeBatches += 1;
    const temporaryFiles = new Set<TemporaryFile>();
    let batchDirectory: string | undefined;
    let batchBytes = 0;

    function reserve(bytes: number) {
      if (reservedBytes + bytes > config.maxTempBytes) {
        const status = batchBytes + bytes > config.maxTempBytes ? 413 : 429;
        throw new UploadRequestError(status, 'UPLOAD_TEMP_LIMIT', 'Temporary upload capacity is exhausted');
      }
      reservedBytes += bytes;
      batchBytes += bytes;
    }

    async function release(temporary: TemporaryFile) {
      try {
        await rm(temporary.path, { force: true });
        temporaryFiles.delete(temporary);
        reservedBytes -= temporary.size;
        batchBytes -= temporary.size;
      } catch {
        log.error({ requestId }, 'Could not remove a temporary upload file');
      }
    }

    try {
      if (signal.aborted) throw cancelled();
      await mkdir(config.directory, { recursive: true, mode: 0o700 });
      batchDirectory = await mkdtemp(join(config.directory, 'batch-'));
      const batch: Array<StagedImage | UploadFailure> = [];

      if (signal.aborted) throw cancelled();
      for await (const part of parts) {
        if (signal.aborted) throw cancelled();
        if (part.type !== 'file' || part.fieldname !== 'files') {
          if (part.type === 'file') part.file.destroy();
          throw new UploadRequestError(400, 'INVALID_UPLOAD_FIELD', 'Send image files in the files form field');
        }
        if (batch.length >= config.maxFiles) {
          part.file.destroy();
          throw new UploadRequestError(413, 'UPLOAD_FILE_COUNT_LIMIT', 'The batch contains too many files');
        }

        const id = randomUUID();
        const originalName = (part.filename || '').replace(/[\u0000-\u001f\u007f]/g, '') || 'image';
        const temporary = { path: join(batchDirectory, id), size: 0 };
        temporaryFiles.add(temporary);
        const stage = await stageImage(part, temporary, id, originalName, signal, reserve);
        if ('success' in stage) await release(temporary);
        batch.push(stage);
      }

      if (signal.aborted) throw cancelled();
      if (!isComplete()) throw new UploadRequestError(400, 'INVALID_MULTIPART', 'The multipart form was incomplete');
      if (!batch.length) throw new UploadRequestError(400, 'UPLOAD_EMPTY', 'Send at least one file');
      if (batch.every((stage) => 'success' in stage)) return { success: false, data: batch };

      return await queue.run(async () => {
        if (signal.aborted) throw cancelled();
        const selectedStorage = await storage.read();
        if (!selectedStorage) {
          throw new UploadRequestError(409, 'STORAGE_NOT_CONFIGURED', 'Configure Tencent Cloud COS before uploading');
        }

        const data: UploadResult[] = [];
        for (const stage of batch) {
          if (signal.aborted) throw cancelled();
          if ('success' in stage) {
            data.push(stage);
            continue;
          }

          const { temporary, id, originalName, input, sha256, width, height } = stage;
          try {
            let object: UploadedObject;
            try {
              object = await uploader.upload(selectedStorage, input);
            } catch {
              log.warn({ requestId }, 'Image upload failed');
              data.push(fileFailure(originalName, 'UPLOAD_FAILED', 'Could not upload the image'));
              continue;
            }

            try {
              const links = formatLinks(object.url);
              insertImage.run(id, originalName, input.fileName, links.url, object.bucket, object.objectKey,
                input.mimeType, temporary.size, width, height, sha256);
              data.push({ success: true, id, fileName: input.fileName, ...links, size: temporary.size,
                width, height, mimeType: input.mimeType });
            } catch {
              log.error({ requestId, bucket: object.bucket, objectKey: object.objectKey }, 'Could not record uploaded object');
              data.push(fileFailure(originalName, 'HISTORY_WRITE_FAILED', 'The uploaded image could not be recorded', requestId));
            }
          } finally {
            await release(temporary);
          }
        }

        return { success: data.every((result) => result.success), data };
      }, signal);
    } finally {
      try {
        if (batchDirectory) await rm(batchDirectory, { recursive: true, force: true });
        for (const temporary of temporaryFiles) reservedBytes -= temporary.size;
      } catch {
        log.error({ requestId }, 'Could not clean temporary upload files');
      } finally {
        activeBatches -= 1;
      }
    }
  }

  return { upload };
}

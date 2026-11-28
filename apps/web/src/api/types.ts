export type LinkFormat = 'url' | 'markdown' | 'html';

export interface AppSettings {
  linkFormat: LinkFormat;
}

export interface ImageRecord {
  id: string;
  originalName: string;
  fileName: string;
  url: string;
  uploader: string;
  bucket: string | null;
  objectKey: string | null;
  mimeType: string | null;
  size: number | null;
  width: number | null;
  height: number | null;
  sha256: string | null;
  createdAt: string;
}

export interface StorageStatus {
  configured: boolean;
  bucket: string;
  appId: string;
  area: string;
  path: string;
  customUrl: string;
  version: 'v5';
  hasSecretId: boolean;
  hasSecretKey: boolean;
}

export interface UploadSuccess {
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

export interface UploadFailure {
  success: false;
  originalName: string;
  code: string;
  message: string;
  requestId?: string;
}

export type UploadResult = UploadSuccess | UploadFailure;

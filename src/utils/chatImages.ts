import type { AgentChatAttachment } from '../types/cmms';

export const MAX_CHAT_IMAGE_ATTACHMENTS = 4;
const MAX_DIMENSION_PX = 1400;
const MAX_BASE64_LENGTH = 5_200_000; // ~3.9MB binary

const ALLOWED_IMAGE_MIME_TYPES = new Set<AgentChatAttachment['mimeType']>([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

function makeAttachmentId(): string {
  return `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to read image data.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(blob);
  });
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Selected file could not be decoded as an image.'));
    img.src = src;
  });
}

function parseDataUrl(
  dataUrl: string
): { mimeType: AgentChatAttachment['mimeType']; dataBase64: string } | null {
  const match = /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/i.exec(
    dataUrl
  );
  if (!match) return null;
  const mimeType = match[1].toLowerCase() as AgentChatAttachment['mimeType'];
  if (!ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) return null;
  return {
    mimeType,
    dataBase64: match[2],
  };
}

export async function prepareImageAttachmentFromFile(
  file: File
): Promise<AgentChatAttachment> {
  if (!file.type || !file.type.startsWith('image/')) {
    throw new Error(`"${file.name || 'File'}" is not a supported image.`);
  }

  const rawDataUrl = await readBlobAsDataUrl(file);
  const directParsed = parseDataUrl(rawDataUrl);

  // Keep small animated GIFs intact when within size budget
  if (
    directParsed &&
    directParsed.mimeType === 'image/gif' &&
    directParsed.dataBase64.length <= MAX_BASE64_LENGTH
  ) {
    return {
      id: makeAttachmentId(),
      mimeType: 'image/gif',
      dataBase64: directParsed.dataBase64,
      previewUrl: rawDataUrl,
      name: file.name.slice(0, 80),
    };
  }

  const img = await loadImageElement(rawDataUrl);
  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  if (!width || !height) {
    throw new Error(`"${file.name || 'Image'}" has invalid dimensions.`);
  }

  const longest = Math.max(width, height);
  const scale = longest > MAX_DIMENSION_PX ? MAX_DIMENSION_PX / longest : 1;
  const targetW = Math.max(1, Math.round(width * scale));
  const targetH = Math.max(1, Math.round(height * scale));

  // If already a reasonably sized JPEG/PNG/WebP under limit, keep as-is when unscaled
  if (
    scale === 1 &&
    directParsed &&
    directParsed.dataBase64.length <= 1_800_000
  ) {
    return {
      id: makeAttachmentId(),
      mimeType: directParsed.mimeType,
      dataBase64: directParsed.dataBase64,
      previewUrl: rawDataUrl,
      name: file.name.slice(0, 80),
    };
  }

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Browser canvas unavailable to process photo.');
  }
  ctx.drawImage(img, 0, 0, targetW, targetH);

  let encodedUrl = canvas.toDataURL('image/jpeg', 0.85);
  let parsed = parseDataUrl(encodedUrl);

  if (parsed && parsed.dataBase64.length > MAX_BASE64_LENGTH) {
    encodedUrl = canvas.toDataURL('image/jpeg', 0.68);
    parsed = parseDataUrl(encodedUrl);
  }

  if (!parsed || parsed.dataBase64.length > MAX_BASE64_LENGTH) {
    throw new Error('Image is still too large after compression. Choose a smaller photo.');
  }

  return {
    id: makeAttachmentId(),
    mimeType: parsed.mimeType,
    dataBase64: parsed.dataBase64,
    previewUrl: encodedUrl,
    name: file.name.slice(0, 80),
  };
}

export function captureVideoFrameAsAttachment(
  video: HTMLVideoElement
): AgentChatAttachment {
  const srcW = video.videoWidth;
  const srcH = video.videoHeight;
  if (!srcW || !srcH) {
    throw new Error('Camera stream is not ready yet.');
  }

  const longest = Math.max(srcW, srcH);
  const scale = longest > MAX_DIMENSION_PX ? MAX_DIMENSION_PX / longest : 1;
  const targetW = Math.max(1, Math.round(srcW * scale));
  const targetH = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Browser canvas unavailable to capture frame.');
  }
  ctx.drawImage(video, 0, 0, targetW, targetH);

  const encodedUrl = canvas.toDataURL('image/jpeg', 0.88);
  const parsed = parseDataUrl(encodedUrl);
  if (!parsed) {
    throw new Error('Failed to encode captured camera photo.');
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return {
    id: makeAttachmentId(),
    mimeType: parsed.mimeType,
    dataBase64: parsed.dataBase64,
    previewUrl: encodedUrl,
    name: `capture-${timestamp}.jpg`,
  };
}

import { md5 } from '@/shared/lib/hash';
import { respData, respErr } from '@/shared/lib/resp';
import { getUserInfo } from '@/shared/models/user';
import { getStorageService } from '@/shared/services/storage';

const MAX_FILES_PER_REQUEST = 10;
const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

interface AllowedImageFormat {
  ext: string;
  contentType: string;
}

// Strictly allow safe raster image formats only.
// Active SVG (`image/svg+xml`) uploads are disallowed because inline-served SVGs
// can execute embedded scripts / event handlers (stored XSS on shared origins).
const ALLOWED_IMAGE_MIME_TYPES: Record<string, AllowedImageFormat> = {
  'image/jpeg': { ext: 'jpg', contentType: 'image/jpeg' },
  'image/jpg': { ext: 'jpg', contentType: 'image/jpeg' },
  'image/png': { ext: 'png', contentType: 'image/png' },
  'image/webp': { ext: 'webp', contentType: 'image/webp' },
  'image/gif': { ext: 'gif', contentType: 'image/gif' },
  'image/avif': { ext: 'avif', contentType: 'image/avif' },
};

function matchesAscii(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.length < offset + text.length) {
    return false;
  }
  for (let i = 0; i < text.length; i += 1) {
    if (bytes[offset + i] !== text.charCodeAt(i)) {
      return false;
    }
  }
  return true;
}

function matchesAvifMagicBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 12 || !matchesAscii(bytes, 4, 'ftyp')) {
    return false;
  }

  // Major brand at bytes 8..11
  if (matchesAscii(bytes, 8, 'avif') || matchesAscii(bytes, 8, 'avis')) {
    return true;
  }

  // Check compatible brands inside the ftyp box (bytes 16..boxSize)
  const boxSize =
    ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
  const scanEnd = Math.min(
    boxSize >= 16 ? boxSize : bytes.length,
    bytes.length,
    64
  );

  for (let offset = 16; offset + 4 <= scanEnd; offset += 4) {
    if (
      matchesAscii(bytes, offset, 'avif') ||
      matchesAscii(bytes, offset, 'avis')
    ) {
      return true;
    }
  }

  return false;
}

function matchesImageMagicBytes(
  bytes: Uint8Array,
  contentType: string
): boolean {
  switch (contentType) {
    case 'image/png':
      return (
        bytes.length >= 8 &&
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47 &&
        bytes[4] === 0x0d &&
        bytes[5] === 0x0a &&
        bytes[6] === 0x1a &&
        bytes[7] === 0x0a
      );
    case 'image/jpeg':
      return (
        bytes.length >= 3 &&
        bytes[0] === 0xff &&
        bytes[1] === 0xd8 &&
        bytes[2] === 0xff
      );
    case 'image/webp':
      return (
        bytes.length >= 12 &&
        matchesAscii(bytes, 0, 'RIFF') &&
        matchesAscii(bytes, 8, 'WEBP')
      );
    case 'image/gif':
      return (
        bytes.length >= 6 &&
        (matchesAscii(bytes, 0, 'GIF87a') || matchesAscii(bytes, 0, 'GIF89a'))
      );
    case 'image/avif':
      return matchesAvifMagicBytes(bytes);
    default:
      return false;
  }
}

export async function POST(req: Request) {
  try {
    const user = await getUserInfo();
    if (!user) {
      return respErr('no auth, please sign in');
    }

    const formData = await req.formData();
    const rawFiles = formData.getAll('files');

    if (!rawFiles || rawFiles.length === 0) {
      return respErr('No files provided');
    }

    if (rawFiles.length > MAX_FILES_PER_REQUEST) {
      return respErr(
        `Too many files. Maximum ${MAX_FILES_PER_REQUEST} files per request`
      );
    }

    const files: File[] = [];
    for (const entry of rawFiles) {
      if (!(entry instanceof File)) {
        return respErr('Invalid file upload');
      }
      files.push(entry);
    }

    const storageService = await getStorageService();
    const uploadResults = [];

    for (const file of files) {
      const mimeType = (file.type || '').split(';')[0].trim().toLowerCase();

      if (mimeType === 'image/svg+xml') {
        return respErr('SVG uploads are not allowed');
      }

      const allowedFormat = ALLOWED_IMAGE_MIME_TYPES[mimeType];
      if (!allowedFormat) {
        return respErr(
          `Unsupported image type for ${file.name}. Allowed types: PNG, JPEG, WebP, GIF, AVIF`
        );
      }

      if (file.size === 0) {
        return respErr(`File ${file.name} is empty`);
      }

      if (file.size > MAX_FILE_SIZE_BYTES) {
        return respErr(
          `File ${file.name} exceeds the ${MAX_FILE_SIZE_BYTES / (1024 * 1024)}MB size limit`
        );
      }

      // Convert file to buffer
      const arrayBuffer = await file.arrayBuffer();
      const body = new Uint8Array(arrayBuffer);

      if (body.byteLength === 0) {
        return respErr(`File ${file.name} is empty`);
      }

      if (body.byteLength > MAX_FILE_SIZE_BYTES) {
        return respErr(
          `File ${file.name} exceeds the ${MAX_FILE_SIZE_BYTES / (1024 * 1024)}MB size limit`
        );
      }

      if (!matchesImageMagicBytes(body, allowedFormat.contentType)) {
        return respErr(
          `File ${file.name} content does not match declared image type`
        );
      }

      const digest = md5(body);
      const key = `${digest}.${allowedFormat.ext}`;

      // If the same image already exists, reuse its URL to save storage space.
      // (Still depends on provider supporting signed HEAD + public url generation.)
      const exists = await storageService.exists({ key });
      if (exists) {
        const publicUrl = storageService.getPublicUrl({ key });
        if (publicUrl) {
          uploadResults.push({
            url: publicUrl,
            key,
            filename: file.name,
            deduped: true,
          });
          continue;
        }
      }

      // Upload to storage using canonical content type and extension from allowlist
      const result = await storageService.uploadFile({
        body,
        key,
        contentType: allowedFormat.contentType,
        disposition: 'inline',
      });

      if (!result.success) {
        console.error('[API] Upload failed:', result.error);
        return respErr(result.error || 'Upload failed');
      }

      uploadResults.push({
        url: result.url,
        key: result.key,
        filename: file.name,
        deduped: false,
      });
    }

    return respData({
      urls: uploadResults.map((r) => r.url),
      results: uploadResults,
    });
  } catch (e) {
    console.error('upload image failed:', e);
    return respErr('upload image failed');
  }
}

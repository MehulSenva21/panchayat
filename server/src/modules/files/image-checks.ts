import { HttpStatus } from '@nestjs/common';
import sharp from 'sharp';
import { AppException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';

/** Image types accepted for upload, identified from the bytes only (never the name or declared type). */
export type ImageType = 'image/jpeg' | 'image/png' | 'image/webp';

/** Largest upload accepted for a profile photo, before re-encoding. */
export const PROFILE_PHOTO_MAX_BYTES = 5 * 1024 * 1024;
/** Decoding refuses anything larger (decompression bombs). */
const MAX_INPUT_PIXELS = 40_000_000;
const MIN_SIDE = 64;
/** Longest side of the stored photo. */
const STORED_SIDE = 1024;

/** The image type, from its leading bytes; null for anything else (SVG, GIF, HEIC, PDF, scripts...). */
export function sniffImageType(bytes: Buffer): ImageType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (
    bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
    bytes.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

const SHARP_FORMAT: Record<ImageType, string> = {
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
};

function invalidImage(message: string): AppException {
  return AppException.badRequest(message, undefined, ErrorCode.IMAGE_INVALID);
}

/**
 * Checks an uploaded profile photo and returns a new WebP made from its decoded pixels: upright
 * (EXIF orientation applied), at most 1024 px on its longest side, and without any metadata
 * (EXIF, GPS position, XMP, ICC comments) or anything else the original file carried. An animated
 * image keeps only its first frame.
 */
export async function sanitizeProfilePhoto(
  bytes: Buffer,
): Promise<{ bytes: Buffer; width: number; height: number; sourceType: ImageType }> {
  if (bytes.length > PROFILE_PHOTO_MAX_BYTES) {
    throw new AppException(
      HttpStatus.PAYLOAD_TOO_LARGE,
      ErrorCode.PAYLOAD_TOO_LARGE,
      'The photo is larger than 5 MB',
    );
  }
  const sourceType = sniffImageType(bytes);
  if (!sourceType) {
    throw new AppException(
      HttpStatus.UNSUPPORTED_MEDIA_TYPE,
      ErrorCode.FILE_TYPE_NOT_ALLOWED,
      'Only JPEG, PNG and WebP photos are accepted',
    );
  }
  const input = () => sharp(bytes, { failOn: 'error', limitInputPixels: MAX_INPUT_PIXELS, animated: false });
  let info: sharp.Metadata;
  try {
    info = await input().metadata();
  } catch {
    throw invalidImage('The photo could not be read');
  }
  if (info.format !== SHARP_FORMAT[sourceType]) throw invalidImage('The photo could not be read');
  const width = info.width ?? 0;
  const height = info.height ?? 0;
  if (Math.min(width, height) < MIN_SIDE)
    throw invalidImage(`The photo must be at least ${MIN_SIDE} px on each side`);
  if (width * height > MAX_INPUT_PIXELS) throw invalidImage('The photo has too many pixels');

  try {
    const { data, info: out } = await input()
      .rotate()
      .resize(STORED_SIDE, STORED_SIDE, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 85 })
      .toBuffer({ resolveWithObject: true });
    return { bytes: data, width: out.width, height: out.height, sourceType };
  } catch {
    throw invalidImage('The photo could not be read');
  }
}

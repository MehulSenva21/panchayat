import sharp from 'sharp';
import { AppException } from '../../common/errors/app.exception';
import { PROFILE_PHOTO_MAX_BYTES, sanitizeProfilePhoto, sniffImageType } from './image-checks';

const image = (format: 'jpeg' | 'png' | 'webp', width = 200, height = 120) =>
  sharp({ create: { width, height, channels: 3, background: { r: 200, g: 60, b: 20 } } })
    [format]()
    .toBuffer();

const codeOf = async (work: Promise<unknown>) => {
  try {
    await work;
  } catch (error) {
    const response = (error as AppException).getResponse() as { code: string };
    return { status: (error as AppException).getStatus(), code: response.code };
  }
  return null;
};

describe('profile photo checks', () => {
  it('identifies JPEG, PNG and WebP from the bytes only', async () => {
    expect(sniffImageType(await image('jpeg'))).toBe('image/jpeg');
    expect(sniffImageType(await image('png'))).toBe('image/png');
    expect(sniffImageType(await image('webp'))).toBe('image/webp');
    expect(sniffImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(sniffImageType(Buffer.from('GIF89a......'))).toBeNull();
    expect(sniffImageType(Buffer.from('%PDF-1.7'))).toBeNull();
    expect(sniffImageType(Buffer.from('MZ\x90\x00'))).toBeNull();
    expect(sniffImageType(Buffer.alloc(0))).toBeNull();
  });

  it('re-encodes to a WebP without metadata, upright and at most 1024 px', async () => {
    const withExif = await sharp({
      create: { width: 2000, height: 1000, channels: 3, background: '#336699' },
    })
      .jpeg()
      .withMetadata({ orientation: 6, exif: { IFD0: { Copyright: 'secret-marker' } } })
      .toBuffer();
    const result = await sanitizeProfilePhoto(withExif);
    expect(result.sourceType).toBe('image/jpeg');
    expect(sniffImageType(result.bytes)).toBe('image/webp');
    // Orientation 6 = rotated 90°: the stored photo is portrait, longest side 1024.
    expect({ width: result.width, height: result.height }).toEqual({ width: 512, height: 1024 });
    const meta = await sharp(result.bytes).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
    expect(result.bytes.includes(Buffer.from('secret-marker'))).toBe(false);
  });

  it('keeps small photos at their size', async () => {
    const result = await sanitizeProfilePhoto(await image('png', 300, 300));
    expect({ width: result.width, height: result.height }).toEqual({ width: 300, height: 300 });
  });

  it('refuses other types, disguised files, broken images, tiny images and oversized uploads', async () => {
    expect(await codeOf(sanitizeProfilePhoto(Buffer.from('<?php system($_GET["c"]); ?>')))).toEqual({
      status: 415,
      code: 'FILE_TYPE_NOT_ALLOWED',
    });
    const jpeg = await image('jpeg');
    // A JPEG header followed by garbage.
    expect(
      await codeOf(sanitizeProfilePhoto(Buffer.concat([jpeg.subarray(0, 20), Buffer.alloc(500, 7)]))),
    ).toEqual({ status: 400, code: 'IMAGE_INVALID' });
    expect(await codeOf(sanitizeProfilePhoto(await image('png', 20, 20)))).toEqual({
      status: 400,
      code: 'IMAGE_INVALID',
    });
    expect(await codeOf(sanitizeProfilePhoto(Buffer.alloc(PROFILE_PHOTO_MAX_BYTES + 1)))).toEqual({
      status: 413,
      code: 'PAYLOAD_TOO_LARGE',
    });
  });

  it('refuses a decompression bomb before decoding it', async () => {
    // 7000 x 7000 = 49 megapixels (limit 40), compresses to a few hundred kB.
    const bomb = await sharp({ create: { width: 7000, height: 7000, channels: 3, background: '#000' } })
      .png({ compressionLevel: 9 })
      .toBuffer();
    expect(bomb.length).toBeLessThan(PROFILE_PHOTO_MAX_BYTES);
    expect(await codeOf(sanitizeProfilePhoto(bomb))).toEqual({ status: 400, code: 'IMAGE_INVALID' });
  });
});

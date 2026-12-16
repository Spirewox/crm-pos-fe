import { MAX_PHOTO_BYTES, PHOTO_TYPES, fitWithin } from './payment-review';

const MAX_SIDE = 1600;

async function decode(file: Blob): Promise<{ source: CanvasImageSource; width: number; height: number; close: () => void }> {
  if ('createImageBitmap' in window) {
    // from-image applies the camera's EXIF rotation, so a portrait receipt stays upright.
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return { source: image, width: image.naturalWidth, height: image.naturalHeight, close: () => undefined };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Shrinks a receipt photo to at most 1600 px on its longest side as a JPEG, well under the
 * backend's 5 MB limit. Falls back to the original file when the browser cannot redraw it
 * but the file is already an accepted type and size.
 */
export async function prepareReceiptPhoto(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/')) throw new Error('Choose a photo of the receipt.');
  try {
    const image = await decode(file);
    try {
      const size = fitWithin(image.width, image.height, MAX_SIDE);
      const canvas = document.createElement('canvas');
      canvas.width = size.width;
      canvas.height = size.height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Canvas unavailable');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, size.width, size.height);
      context.drawImage(image.source, 0, 0, size.width, size.height);
      for (const quality of [0.85, 0.7, 0.5]) {
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
        if (blob && blob.size <= MAX_PHOTO_BYTES) return blob;
      }
    } finally {
      image.close();
    }
  } catch { /* Fall through to the original file below. */ }
  if (PHOTO_TYPES.includes(file.type) && file.size <= MAX_PHOTO_BYTES) return file;
  throw new Error('Could not read this photo. Take it again, or enter the payment reference instead.');
}

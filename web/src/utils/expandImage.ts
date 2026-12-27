import { compatibleImageSpec } from '../../../shared/ark-image.ts';
import { blendWidth, ratioValue, type ImageExpand, type RatioChoice, type planExpansion } from '../../../shared/image-expand.ts';
import { getAllowedAspectRatios, getAllowedResolutions } from '../../../shared/model-capabilities.ts';
import type { ModelDescriptor, ProviderConfig } from '../../../shared/types.ts';

type Plan = ReturnType<typeof planExpansion>;
const mode = 'image-to-image';

/** The shapes this model really returns. Some channels answer 16:9 with a 3:2 picture. */
export function expandRatios(model: ModelDescriptor, provider?: ProviderConfig, resolution?: string): RatioChoice[] {
  return getAllowedAspectRatios('image', model, mode).flatMap(aspectRatio => {
    const size = provider?.kind === 'openai-compatible' && provider.baseUrl
      ? compatibleImageSpec(provider.id, provider.baseUrl, model, { aspectRatio, resolution, mode }, 1).size : undefined;
    const value = ratioValue(size ?? aspectRatio);
    return value ? [{ aspectRatio, value }] : [];
  });
}

export function namedRatios(choices: readonly RatioChoice[]) {
  return choices.filter(({ aspectRatio, value }) => Math.abs(value / (ratioValue(aspectRatio) ?? 0) - 1) < 0.03);
}

/** The first tier with enough pixels for the canvas, else the largest one. */
export function expandResolution(model: ModelDescriptor, { aspectRatio, canvas }: Plan) {
  const needed = Math.sqrt(canvas.width * canvas.height) * 0.9;
  const tiers = getAllowedResolutions('image', model, aspectRatio, mode)
    .map(tier => ({ tier, side: Number.parseFloat(tier) * (/k$/i.test(tier) ? 1024 : 1) }))
    .sort((a, b) => a.side - b.side);
  return (tiers.find(({ side }) => side >= needed) ?? tiers.at(-1))?.tier;
}

async function toPng(canvas: OffscreenCanvas, name: string) {
  return new File([await canvas.convertToBlob({ type: 'image/png' })], name, { type: 'image/png' });
}

function surface({ width, height }: Plan['canvas']) {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas is unavailable.');
  return { canvas, context };
}

/** The original on a larger, empty canvas. */
export function padPicture(bitmap: ImageBitmap, { canvas: size, picture }: Plan, name: string) {
  const { canvas, context } = surface(size);
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, picture.x, picture.y, picture.width, picture.height);
  return toPng(canvas, name);
}

/** Transparent where the model may paint. It overlaps the original by the band that is blended later. */
export function expandMask({ canvas: size, picture }: Plan, name: string) {
  const { canvas, context } = surface(size);
  const band = blendWidth(picture);
  const left = picture.x > 0 ? band : 0;
  const top = picture.y > 0 ? band : 0;
  const right = picture.x + picture.width < size.width ? band : 0;
  const bottom = picture.y + picture.height < size.height ? band : 0;
  context.fillRect(picture.x + left, picture.y + top, picture.width - left - right, picture.height - top - bottom);
  return toPng(canvas, name);
}

export function expandData(source: string, { picture, crop }: Plan): ImageExpand {
  return { source, picture, ...(crop && { crop }) };
}

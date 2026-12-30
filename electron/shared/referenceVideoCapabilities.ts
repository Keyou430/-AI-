import type { ReferenceAspectRatio, ReferenceResolution } from '../../src/types/referenceProject';

export const REFERENCE_IMAGE_MAX_COUNT = 50;
export const REFERENCE_IMAGE_MAX_BYTES = 30 * 1024 * 1024;
export const REFERENCE_AUDIO_MAX_BYTES = 15 * 1024 * 1024;
export const REFERENCE_AUDIO_MIME_TYPES = ['audio/wav', 'audio/x-wav', 'audio/mpeg', 'audio/mp3'] as const;

/** 界面与收费前校验共用官方档位；未知模型绝不推断其支持4K。 */
export function getReferenceVideoCapabilities(model = '', resolution?: string): { resolutions: ReferenceResolution[]; aspectRatios: ReferenceAspectRatio[] } {
  const resolutions: ReferenceResolution[] = ['480P', '720P', '1080P'];
  if (model === 'happywan-prime' || model === 'happywan-prime-us') resolutions.push('4K');
  const aspectRatios: ReferenceAspectRatio[] = ['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];
  if (resolution === '4K' && resolutions.includes('4K')) aspectRatios.push('UHD', 'DCI');
  return { resolutions, aspectRatios };
}

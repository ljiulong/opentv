export type SubtitleStyleKind = 'classic' | 'cinema' | 'vivid';

export interface ShotCaption {
  dialogue?: string;
  /** Only show dialogue on this shot. Otherwise an empty line falls back to the scene description. */
  subtitleSource?: 'dialogue';
}

export interface EditorSubtitleItem {
  style?: SubtitleStyleKind;
  id: string;
  startSec: number;
  endSec: number;
  text: string;
}

// Media colors are independent of the application's light or dark theme.
export const subtitleInk = { white: '#ffffff', black: '#000000', yellow: '#ffdc32', classicBar: '#000000d6', vividBar: '#000000a3' } as const;

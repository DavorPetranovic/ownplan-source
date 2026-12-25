declare module 'troika-three-text' {
  import type { BufferGeometry, Color, Material, Mesh, Object3DEventMap } from 'three';

  /** The events a Text dispatches around a layout sync. */
  interface TextEventMap extends Object3DEventMap {
    syncstart: object;
    synccomplete: object;
  }

  /**
   * Load a font (and lay out `characters` with it) ahead of the first Text that
   * needs it. Without `font` troika resolves its default fonts. drei's `<Text>`
   * suspends on exactly this call.
   */
  export function preloadFont(
    options: { font?: string; characters?: string | string[]; sdfGlyphSize?: number },
    callback: () => void,
  ): void;

  /** The SDF text mesh drei's `<Text>` wraps (the members of a batch, stage 15). */
  export class Text extends Mesh<BufferGeometry, Material | Material[], TextEventMap> {
    text: string;
    fontSize: number;
    color: string | number | Color | null;
    anchorX: number | string;
    anchorY: number | string;
    outlineWidth: number | string;
    outlineColor: string | number | Color;
    maxWidth: number;
    textAlign: 'left' | 'right' | 'center' | 'justify';
    fillOpacity: number;
    sync(callback?: () => void): void;
    dispose(): void;
  }

  /** @experimental troika's batch: every member Text drawn in one call (needs float textures). */
  export class BatchedText extends Text {
    addText(text: Text): void;
    removeText(text: Text): void;
  }
}

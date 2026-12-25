/**
 * drei `<Text>` with its own Suspense boundary, and the default font fetched
 * as soon as the plan code loads.
 *
 * drei's Text suspends until troika has loaded its font. Without a boundary of
 * its own, the suspension climbs to the nearest one above it, so a whole layer
 * (all of Annotations2D, with its area schedule) is thrown away and mounted
 * again once the font arrives, and the plan waits for it. With a boundary per
 * label only the label waits; the layer commits and draws at once, and the
 * label appears as soon as the font is ready.
 */
import { forwardRef, Suspense, type ComponentProps, type ElementRef } from 'react';
import { Text as DreiText } from '@react-three/drei';
import { preload } from 'suspend-react';
import { preloadFont } from 'troika-three-text';
import { SCREEN_FONT_URLS } from '../text/screenFonts';

/**
 * The key drei's Text suspends on for a Text with no `font` and no
 * `characters` prop (every Text in the app): `['troika-text', font, characters]`.
 */
export const DEFAULT_TEXT_FONT_KEY: readonly unknown[] = ['troika-text', undefined, undefined];

/** drei's key for a Text with `font` set to a URL: a text style's face (Dev Note 951f72fb). */
export const textFontKey = (font: string | undefined): unknown[] => ['troika-text', font, undefined];

/**
 * Start loading the default font and every text face (12 small latin .woff
 * files) under drei's own suspend keys, so the first Text in a face finds it
 * loaded (or loading) and a note does not blank while a font is fetched when
 * its style's font, B or I changes. Browser only: troika needs a Worker.
 */
export const preloadDefaultTextFont = (): void => {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') return;
  for (const font of [undefined, ...SCREEN_FONT_URLS])
    preload(() => new Promise<void>((res) => preloadFont({ font, characters: undefined }, res)), textFontKey(font));
};

preloadDefaultTextFont();

type TextProps = ComponentProps<typeof DreiText>;

export const Text = forwardRef<ElementRef<typeof DreiText>, TextProps>(function SdfText(props, ref) {
  return (
    <Suspense fallback={null}>
      <DreiText ref={ref} {...props} />
    </Suspense>
  );
});

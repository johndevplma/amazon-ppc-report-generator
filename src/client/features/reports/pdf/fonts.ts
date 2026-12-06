/**
 * Browser font sources: Vite serves the Roboto WOFF files as hashed assets (loaded only when a PDF
 * is generated, since this module is reached through the lazily imported pdf/index.ts).
 */
import { registerPdfFonts } from './theme';

import latinRegular from '@fontsource/roboto/files/roboto-latin-400-normal.woff?url';
import latinItalic from '@fontsource/roboto/files/roboto-latin-400-italic.woff?url';
import latinBold from '@fontsource/roboto/files/roboto-latin-700-normal.woff?url';
import latinBoldItalic from '@fontsource/roboto/files/roboto-latin-700-italic.woff?url';
import latinExtRegular from '@fontsource/roboto/files/roboto-latin-ext-400-normal.woff?url';
import latinExtItalic from '@fontsource/roboto/files/roboto-latin-ext-400-italic.woff?url';
import latinExtBold from '@fontsource/roboto/files/roboto-latin-ext-700-normal.woff?url';
import latinExtBoldItalic from '@fontsource/roboto/files/roboto-latin-ext-700-italic.woff?url';
import symbolsRegular from '@fontsource/roboto/files/roboto-symbols-400-normal.woff?url';
import symbolsItalic from '@fontsource/roboto/files/roboto-symbols-400-italic.woff?url';
import symbolsBold from '@fontsource/roboto/files/roboto-symbols-700-normal.woff?url';
import symbolsBoldItalic from '@fontsource/roboto/files/roboto-symbols-700-italic.woff?url';

export function registerBrowserPdfFonts(): void {
  registerPdfFonts({
    latin: {
      '400-normal': latinRegular,
      '400-italic': latinItalic,
      '700-normal': latinBold,
      '700-italic': latinBoldItalic,
    },
    'latin-ext': {
      '400-normal': latinExtRegular,
      '400-italic': latinExtItalic,
      '700-normal': latinExtBold,
      '700-italic': latinExtBoldItalic,
    },
    symbols: {
      '400-normal': symbolsRegular,
      '400-italic': symbolsItalic,
      '700-normal': symbolsBold,
      '700-italic': symbolsBoldItalic,
    },
  });
}

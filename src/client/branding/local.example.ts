// Copy to src/client/branding/local/index.ts (gitignored), next to your banner images, to brand the app and PDFs.
// Banners are drawn edge to edge, 612pt wide; give their pixel size for the aspect ratio.
import type { Branding } from './types';
// import header from './pdf-header.png?inline';
// import footer from './pdf-footer.png?inline';

export const branding: Branding = {
  agencyName: 'Acme Agency',
  pdfHeader: null, // { src: header, width: 1131, height: 183 },
  pdfFooter: null, // { src: footer, width: 940, height: 119 },
};

/**
 * Agency branding: the name shown in the app and on the PDFs, and the PDF letterhead.
 *
 * `@branding` resolves to `src/client/branding/local/` when that folder exists (gitignored: a real agency's name and
 * banner images), otherwise to the neutral `src/client/branding/default/` committed in the repo. Tests always use the
 * default. See docs/SETUP.md, "Branding".
 */
export interface BrandImage {
  /** A PNG or JPEG data URI (import the file with `?inline`). */
  src: string;
  /** Pixel size, for the aspect ratio. The image is drawn edge to edge, 612pt wide. */
  width: number;
  height: number;
}

export interface Branding {
  /** Shown under the app name in the sidebar and used as the PDF author. */
  agencyName: string;
  /** Letterhead at the top of every PDF page; null = a plain band with the agency name. */
  pdfHeader: BrandImage | null;
  /** Letterhead at the bottom of every PDF page; null = a plain band. */
  pdfFooter: BrandImage | null;
}

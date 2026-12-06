/**
 * Bordered data table for the report PDFs (v2 ASIN table, v1 account table). Rows never split;
 * the header row repeats at the top of every page the table runs onto.
 */
import { Text, View } from '@react-pdf/renderer';
import { COLORS, FONT_FAMILY, PAGE } from './theme';

export type RowKind = 'header' | 'body' | 'total';

export interface TableColumn {
  width: number;
  /** Fill per row kind; undefined = white. */
  fill: Partial<Record<RowKind, string>>;
  /** Header font size for this column when it must be smaller than the table's (long words in a narrow column). */
  headerFontSize?: number;
  /** Header text to print instead of the header cell's (a type name broken inside a word that fits no width). */
  headerText?: string;
}

const BORDER = 0.75;

function Row({
  cells,
  kind,
  columns,
  fontSize,
  first,
}: {
  cells: readonly string[];
  kind: RowKind;
  columns: readonly TableColumn[];
  fontSize: number;
  first?: boolean;
}) {
  return (
    <View
      style={{ flexDirection: 'row', borderColor: COLORS.border, borderBottomWidth: BORDER, borderTopWidth: first ? BORDER : 0 }}
      wrap={false}
    >
      {cells.map((text, i) => (
        <View
          key={i}
          style={{
            width: columns[i]?.width,
            backgroundColor: columns[i]?.fill[kind],
            borderColor: COLORS.border,
            borderRightWidth: BORDER,
            borderLeftWidth: i === 0 ? BORDER : 0,
            paddingHorizontal: 1,
            paddingVertical: kind === 'header' ? 4 : 5,
            justifyContent: 'center',
          }}
        >
          <Text
            style={{
              fontFamily: FONT_FAMILY,
              fontSize: kind === 'header' ? (columns[i]?.headerFontSize ?? fontSize) : fontSize,
              lineHeight: 1.2,
              fontWeight: kind === 'body' ? 400 : 700,
              color: COLORS.black,
              textAlign: 'center',
            }}
          >
            {kind === 'header' ? (columns[i]?.headerText ?? text) : text}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** `left` is the table's page x (it may extend past the 72pt text margin, like the templates). */
export function TablePdf({
  columns,
  header,
  rows,
  total,
  fontSize,
  left,
}: {
  columns: readonly TableColumn[];
  header: readonly string[];
  rows: readonly (readonly string[])[];
  total: readonly string[];
  fontSize: number;
  left: number;
}) {
  const width = columns.reduce((a, c) => a + c.width, 0);
  return (
    <View style={{ width, marginLeft: left - PAGE.marginX, marginTop: 12 }}>
      <View fixed>
        <Row cells={header} kind="header" columns={columns} fontSize={fontSize} first />
      </View>
      {rows.map((r, i) => (
        <Row key={i} cells={r} kind="body" columns={columns} fontSize={fontSize} />
      ))}
      <Row cells={total} kind="total" columns={columns} fontSize={fontSize} />
    </View>
  );
}

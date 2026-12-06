/**
 * The 10 metric cards (2 rows x 5) of the report PDFs: overall cards in v1/v2, per-ASIN cards in v1.
 * Every string comes from `metricCell`, so the PDF matches the Summary screen exactly.
 */
import { Path, Svg, Text, View } from '@react-pdf/renderer';
import { METRIC_CARDS, TONE_COLORS, metricCell, type MetricCard, type MetricSet } from '@shared/metrics';
import { COLORS, FONT_FAMILY, PAGE } from './theme';

const GRID_WIDTH = PAGE.width - 2 * PAGE.marginX;
const CARD_WIDTH = GRID_WIDTH / 5;
const BORDER = 0.75;

/** Biggest value size that keeps a value on one line inside a ~93pt card. */
export function valueFontSize(text: string): number {
  const n = text.length;
  if (n <= 8) return 16;
  if (n <= 10) return 14;
  if (n <= 12) return 12;
  return 10.5;
}

/** "↑" / "↓" drawn as a path (Roboto has no arrow glyphs). */
export function ArrowIcon({ dir, color, size }: { dir: '↑' | '↓'; color: string; size: number }) {
  // A thin shaft and a head, in a 6x10 box; flipped for down.
  const d = dir === '↑' ? 'M3 0 L6 3.4 L3.6 3.4 L3.6 10 L2.4 10 L2.4 3.4 L0 3.4 Z' : 'M3 10 L6 6.6 L3.6 6.6 L3.6 0 L2.4 0 L2.4 6.6 L0 6.6 Z';
  return (
    <Svg width={size * 0.6} height={size} viewBox="0 0 6 10">
      <Path d={d} fill={color} />
    </Svg>
  );
}

function Card({ card, metrics, first, firstRow }: { card: MetricCard; metrics: MetricSet; first: boolean; firstRow: boolean }) {
  const cell = metricCell(card.key, metrics[card.key]);
  const color = TONE_COLORS[cell.change.tone] ?? COLORS.black;
  const pct = cell.change.arrow ? cell.change.text.replace(/^[↑↓]\s*/, '') : cell.change.text;
  return (
    <View
      style={{
        width: CARD_WIDTH,
        backgroundColor: card.fill === 'purple' ? COLORS.cardPurple : COLORS.cardGreen,
        borderColor: COLORS.border,
        borderRightWidth: BORDER,
        borderBottomWidth: BORDER,
        borderLeftWidth: first ? BORDER : 0,
        borderTopWidth: firstRow ? BORDER : 0,
        paddingTop: 9,
        paddingBottom: 7,
        paddingHorizontal: 3,
        alignItems: 'center',
        fontFamily: FONT_FAMILY,
        color: COLORS.black,
      }}
    >
      <Text style={{ fontSize: 9, fontWeight: 700, marginBottom: 6 }}>{card.label}</Text>
      <View style={{ height: 22, justifyContent: 'center' }}>
        <Text style={{ fontSize: valueFontSize(cell.current), fontWeight: 700 }}>{cell.current}</Text>
      </View>
      <Text style={{ fontSize: 9, fontStyle: 'italic', marginTop: 4 }}>prev. report</Text>
      <Text style={{ fontSize: 12, marginTop: 2 }}>{cell.previous}</Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 3 }}>
        {cell.change.arrow ? (
          <View style={{ marginRight: 1.5 }}>
            <ArrowIcon dir={cell.change.arrow} color={color} size={8} />
          </View>
        ) : null}
        <Text style={{ fontSize: 9, fontWeight: 700, color }}>{pct}</Text>
      </View>
    </View>
  );
}

/** The card grid; never split across pages. */
export function MetricCardsPdf({ metrics }: { metrics: MetricSet }) {
  const rows = [METRIC_CARDS.slice(0, 5), METRIC_CARDS.slice(5, 10)];
  return (
    <View wrap={false}>
      {rows.map((row, r) => (
        <View key={r} style={{ flexDirection: 'row' }}>
          {row.map((card, i) => (
            <Card key={card.key} card={card} metrics={metrics} first={i === 0} firstRow={r === 0} />
          ))}
        </View>
      ))}
    </View>
  );
}

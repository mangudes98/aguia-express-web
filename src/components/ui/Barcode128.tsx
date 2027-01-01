import { code128BPattern } from "../../lib/code128";

export default function Barcode128({
  value,
  height = 64,
}: {
  value: string;
  height?: number;
}) {
  try {
    const pattern = code128BPattern(value);
    const quietZone = 10;
    let x = quietZone;
    const bars: { x: number; width: number }[] = [];

    for (let index = 0; index < pattern.length; index += 1) {
      const width = Number(pattern[index]);
      if (index % 2 === 0) bars.push({ x, width });
      x += width;
    }

    const viewWidth = x + quietZone;
    const barHeight = height - 10;

    return (
      <svg
        role="img"
        aria-label={`Código de barras Code 128 para ${value}`}
        viewBox={`0 0 ${viewWidth} ${height}`}
        preserveAspectRatio="xMidYMid meet"
        shapeRendering="crispEdges"
        style={{ display: "block", width: "min(100%, 560px)", height }}
      >
        <rect width={viewWidth} height={height} fill="#fff" />
        {bars.map((bar, index) => (
          <rect
            key={`${bar.x}-${index}`}
            x={bar.x}
            y={5}
            width={bar.width}
            height={barHeight}
            fill="#111827"
          />
        ))}
      </svg>
    );
  } catch (error) {
    return (
      <div
        role="alert"
        style={{
          maxWidth: 560,
          padding: "18px 22px",
          border: "1px solid #fed7aa",
          borderRadius: 12,
          background: "#fff7ed",
          color: "#9a3412",
          fontSize: 13,
          fontWeight: 700,
          textAlign: "center",
        }}
      >
        {error instanceof Error
          ? error.message
          : "Código incompatível com Code 128-B."}
        {" "}Use o QR original para este pacote.
      </div>
    );
  }
}

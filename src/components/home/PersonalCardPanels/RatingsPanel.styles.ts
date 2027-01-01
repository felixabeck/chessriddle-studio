export const tooltipContentStyle = {
    backgroundColor: "var(--mantine-color-body)",
    boxShadow: "var(--mantine-shadow-md)",
    borderRadius: "var(--mantine-radius-default)",
    border: "calc(0.0625rem * var(--mantine-scale)) solid var(--mantine-color-default-border)",
};

export const tooltipCursorStyle = {
    stroke: "var(--cf-border-strong)",
    strokeWidth: 1,
    strokeDasharray: "5 5",
};

export const linearGradientProps = {
    id: "colorRating",
    x1: "0",
    y1: "0",
    x2: "0",
    y2: "1",
};

export const gradientStops = [
    { offset: "5%", stopColor: "var(--cf-primary)", stopOpacity: 1 },
    { offset: "95%", stopColor: "var(--cf-primary)", stopOpacity: 0.1 },
];

/** XAxis height at 100% text size (6px tick + 12px margin + 24px label); extra height is added only above 100% so the 100% card still fits a 900px viewport. */
const BASE_X_AXIS_HEIGHT = 42;

/**
 * Time-axis spacing and height for both rating charts, scaled with the text-size setting so the
 * lowest Y-axis rating label never touches or overlaps the first X-axis date label, while
 * `extraChartHeight` preserves the plot height so Y-axis ticks are not dropped at large text sizes.
 */
export function ratingTimeAxisProps(fontSize: number): {
    tickMargin: number;
    height: number;
    extraChartHeight: number;
} {
    const scale = fontSize / 100;
    const tickMargin = Math.ceil(12 * scale);
    const height = Math.ceil(6 + tickMargin + 24 * scale);
    return {
        tickMargin,
        height,
        extraChartHeight: Math.max(0, height - BASE_X_AXIS_HEIGHT),
    };
}

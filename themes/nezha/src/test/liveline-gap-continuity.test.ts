import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { Script } from "node:vm";
import { describe, expect, test } from "vitest";

type Point = { time: number; value: number };
type Path = { start: [number, number]; curves: number[][] };
const windowSecs = 30;
const width = 100;
const pixelSpeed = width / windowSecs;
const cjs = createRequire(import.meta.url).resolve("liveline");

// Read the real, installed dependency entrypoints rather than duplicating
// their selection or spline code in the fixture. Substitute only canvas I/O.
function renderer(name: string) {
	const source = readFileSync(join(dirname(cjs), name), "utf8");
	const section = (start: string, end: string) =>
		source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
	return new Script(`
		${section("function drawSpline(", "// src/draw/dot")}
		({ quietLinePoints, drawLine })
	`).runInNewContext() as {
		quietLinePoints: (data: Point[], visible: Point[], leftEdge: number, window: number) => Point[];
		drawLine: (
			ctx: unknown, layout: unknown, palette: unknown, selected: Point[],
			value: number, now: number, fill: boolean, scrub: null, scrubAmount: number,
			reveal: number, nowMs: number, colorBlend: number, quiet: boolean,
		) => void;
	};
}

function draw(engine: ReturnType<typeof renderer>, data: Point[], leftEdge: number) {
	const visible = data.filter(p => p.time >= leftEdge - 2 && p.time <= leftEdge + windowSecs);
	const selected = engine.quietLinePoints(data, visible, leftEdge, windowSecs);
	const path: Path = { start: [Infinity, 0], curves: [] };
	const canvas = {
		globalAlpha: 1,
		save() {}, restore() {}, rect() {}, clip() {}, beginPath() {}, stroke() {},
		moveTo(x: number, y: number) { path.start = [x, y]; },
		bezierCurveTo(...args: number[]) { path.curves.push(args); },
	};
	const toX = (time: number) => (time - leftEdge) * pixelSpeed;
	engine.drawLine(canvas, {
		h: 24, w: width, pad: { left: 0, right: 0, top: 0, bottom: 0 },
		toX, toY: (value: number) => value, chartW: width, chartH: 24,
	}, { line: "#ffffff", lineWidth: 1.5 }, selected, data[data.length - 1].value,
	leftEdge + windowSecs, false, null, 0, 1, 0, 1, true);
	return { path, selected, visible };
}

function ordinate(path: Path, x: number) {
	let [startX, startY] = path.start;
	for (const [, y1, , y2, endX, endY] of path.curves) {
		if (x >= startX && x <= endX && endX > startX) {
			// Liveline's Bézier x handles divide the segment into thirds.
			const t = (x - startX) / (endX - startX);
			const u = 1 - t;
			return u ** 3 * startY + 3 * u ** 2 * t * y1 + 3 * u * t ** 2 * y2 + t ** 3 * endY;
		}
		startX = endX;
		startY = endY;
	}
	return undefined;
}

describe.each(["index.js", "index.cjs"])("Liveline short seam (%s)", name => {
	test("a 24s seam remains painted at the moving left edge when the real anchor passes the old cutoff", () => {
		const engine = renderer(name);
		const data = [0, 24, 27, 30, 33, 36, 38].map((time, index) =>
			Object.freeze({ time, value: [13, 14, 19, 4, 11, 17, 6][index] }));
		const before = draw(engine, data, 8.99);
		const after = draw(engine, data, 9.01);
		expect(after.visible).not.toContain(data[0]);
		expect(after.selected[0]).toBe(data[0]);
		expect(after.selected[1]).toBe(data[1]);
		expect(before.selected).toEqual(after.selected);
		expect(ordinate(after.path, 1)).toBeDefined();
		expect(ordinate(after.path, 1 - 0.02 * pixelSpeed)).toBeCloseTo(ordinate(before.path, 1)!, 8);
		expect(after.path.start[0]).toBeLessThan(0);
	});

	test("does not extend the old clip across a gap longer than its viewport", () => {
		const engine = renderer(name);
		const longData = [0, 33, 36, 39].map(time => ({ time, value: time / 3 }));
		expect(draw(engine, longData, 8.99).selected[0]).toBe(longData[0]);
		expect(draw(engine, longData, 9.01).selected.every(point => point.time > 0)).toBe(true);
		const withOlderNeighbors = [-6, -3, 0, 31, 34, 37].map(time => ({ time, value: time / 3 }));
		expect(draw(engine, withOlderNeighbors, 7).selected.map(point => point.time)).toEqual([0, 31, 34, 37]);
		const bounded = [0, 30, 33, 36].map(time => ({ time, value: time / 3 }));
		expect(draw(engine, bounded, 10).selected[0]).toBe(bounded[0]);
	});

	test("releasing the offscreen anchor does not move the first ordinary wave segment", () => {
		const engine = renderer(name);
		const data = [0, 24, 27, 30, 33, 36, 38].map((time, index) =>
			({ time, value: [2, 10, 11, 19, 20, 6, 17][index] }));
		const before = draw(engine, data, 28.99);
		const after = draw(engine, data, 29.01);
		expect(before.selected[0]).toBe(data[0]);
		expect(after.selected[0]).toBe(data[1]);
		for (let x = 0; x <= 25; ++x) {
			const earlier = ordinate(before.path, x)!;
			const later = ordinate(after.path, x - 0.02 * pixelSpeed)!;
			expect(Math.abs(earlier - later)).toBeLessThan(0.25);
		}
	});
});

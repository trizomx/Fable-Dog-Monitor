import type { TaskLatencyResponse } from "../../themes/nezha/src/lib/monitor-api";
export function hasLatencyWindow(data: TaskLatencyResponse): boolean;
export function mergeTaskLatencyWindow(previous: TaskLatencyResponse, next: TaskLatencyResponse): TaskLatencyResponse | null;
export function mergeTaskLatencyRepair(data: TaskLatencyResponse, patch: TaskLatencyResponse, hour: number): TaskLatencyResponse | null;

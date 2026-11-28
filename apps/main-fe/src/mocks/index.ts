import { RunInputSchema, StepMetricsSchema } from "@sentra/contracts";
import runInputJson from "./run-input.mock.json";
import stepMetricsJson from "./step-metrics.mock.json";

export const runInput = RunInputSchema.parse(runInputJson);
export const stepMetrics = StepMetricsSchema.array().parse(stepMetricsJson);

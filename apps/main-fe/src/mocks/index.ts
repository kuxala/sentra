import { RaceEventSchema, RunInputSchema, StepMetricsSchema } from "@sentra/contracts";
import runInputJson from "./run-input.mock.json";
import raceJson from "./race.mock.json";
import stepMetricsJson from "./step-metrics.mock.json";

export const runInput = RunInputSchema.parse(runInputJson);
export const stepMetrics = StepMetricsSchema.array().parse(stepMetricsJson);
export const raceEvents = RaceEventSchema.array().parse(raceJson);

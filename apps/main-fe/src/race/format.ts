export function formatElapsed(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

export function formatCost(costUsd: number): string {
  return `$${costUsd.toFixed(costUsd < 0.01 ? 4 : 3)}`;
}

export const EXACT_EQUALIZATION_TOLERANCE_PERCENT = 1;
export const POPULATION_SERIES = 'T_20_CENS_Total';

export type PopulationReadiness = {
  maxDeviationPercent: number | null;
  fullyAssigned: boolean;
};

export const UNKNOWN_POPULATION_READINESS: PopulationReadiness = {
  maxDeviationPercent: null,
  fullyAssigned: false,
};

/** totals[0] is unassigned; subsequent entries are the districts. */
export function getPopulationReadiness(totals: readonly number[], fullyAssigned: boolean): PopulationReadiness {
  if (totals.length < 2 || totals.some(value => !Number.isFinite(value) || value < 0)) {
    return { ...UNKNOWN_POPULATION_READINESS };
  }
  const total = totals.reduce((sum, value) => sum + value, 0);
  const ideal = total / (totals.length - 1);
  if (ideal <= 0) return { ...UNKNOWN_POPULATION_READINESS };
  return {
    maxDeviationPercent: Math.max(...totals.slice(1).map(value => Math.abs(value - ideal) / ideal * 100)),
    fullyAssigned: fullyAssigned && totals[0] === 0,
  };
}

export function canEqualizeExactly(readiness: PopulationReadiness): boolean {
  return readiness.fullyAssigned && readiness.maxDeviationPercent !== null &&
    Number.isFinite(readiness.maxDeviationPercent) &&
    readiness.maxDeviationPercent <= EXACT_EQUALIZATION_TOLERANCE_PERCENT;
}

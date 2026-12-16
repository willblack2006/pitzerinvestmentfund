// "A typical student-fund policy": the values the Settings button fills in (the keys are the real setting keys).
// The fund has no maximum-cash setting, so that part of a typical policy is not offered.
export const TYPICAL_STUDENT_FUND_IPS = { maxPositionPct: 10, maxSectorPct: 30, minCashPct: 2, minPositions: 20, maxPositions: 45 };

// Pure: the form values after pressing the button (everything else is left as it was).
export const applyPreset = (current = {}, preset = TYPICAL_STUDENT_FUND_IPS) => ({ ...current, ...preset });

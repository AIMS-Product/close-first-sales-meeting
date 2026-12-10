/** Repeat only the read-only capture, before any release intent or CRM write. */
export async function captureConsistentCohort<T extends {population: {complete: boolean}}>(
  capture: (attempt: number) => Promise<T>
): Promise<T> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const raw = await capture(attempt)
    if (raw.population.complete === true) return raw
  }
  throw new Error('cohort_population_changed_during_capture')
}

import { describe, expect, it } from 'vitest'
import type { RoutineExercise } from '../../domains/routine/types'
import { getWeightIncreaseRecommendation, type ProgressionSession } from './progression'

describe('progression calculations', () => {
  it('recommends weight increase after two completed high-rep sessions', () => {
    const recommendation = getWeightIncreaseRecommendation(exercise, [
      session('2026-07-18', [
        set(0, 60, 10, 2),
        set(1, 60, 10, 2),
        set(2, 60, 10, 3),
      ]),
      session('2026-07-20', [
        set(0, 62.5, 10, 2),
        set(1, 62.5, 11, 2),
        set(2, 62.5, 10, 2),
      ]),
    ])

    expect(recommendation).toMatchObject({
      currentWeightKg: 62.5,
      exerciseId: exercise.id,
      exerciseName: exercise.name,
      suggestedIncreaseLabel: '+2.5 kg',
    })
  })

  it('does not count drop sets for weight increase', () => {
    const recommendation = getWeightIncreaseRecommendation(exercise, [
      session('2026-07-18', [set(0, 60, 8, 1), dropSet(0, 40, 12, 3), dropSet(1, 40, 12, 3)]),
      session('2026-07-20', [set(0, 60, 8, 1), dropSet(0, 40, 12, 3), dropSet(1, 40, 12, 3)]),
    ])

    expect(recommendation).toBeNull()
  })

  it('does not recommend with low RIR or incomplete target sets', () => {
    expect(
      getWeightIncreaseRecommendation(exercise, [
        session('2026-07-18', [set(0, 60, 10, 1), set(1, 60, 10, 2), set(2, 60, 10, 2)]),
        session('2026-07-20', [set(0, 60, 10, 2), set(1, 60, 10, 2), set(2, 60, 10, 2)]),
      ]),
    ).toBeNull()

    expect(
      getWeightIncreaseRecommendation(exercise, [
        session('2026-07-18', [set(0, 60, 10, 2), set(1, 60, 10, 2)]),
        session('2026-07-20', [set(0, 60, 10, 2), set(1, 60, 10, 2), set(2, 60, 10, 2)]),
      ]),
    ).toBeNull()
  })

  it('does not recommend when target sets use different weights', () => {
    const recommendation = getWeightIncreaseRecommendation(exercise, [
      session('2026-07-18', [set(0, 60, 10, 2), set(1, 60, 10, 2), set(2, 57.5, 10, 2)]),
      session('2026-07-20', [set(0, 62.5, 10, 2), set(1, 62.5, 10, 2), set(2, 60, 10, 2)]),
    ])

    expect(recommendation).toBeNull()
  })

  it('does not recommend with missing or invalid weight data', () => {
    expect(
      getWeightIncreaseRecommendation(exercise, [
        session('2026-07-18', [set(0, 60, 10, 2), set(1, 0, 10, 2), set(2, 60, 10, 2)]),
        session('2026-07-20', [set(0, 60, 10, 2), set(1, 60, 10, 2), set(2, 60, 10, 2)]),
      ]),
    ).toBeNull()

    expect(
      getWeightIncreaseRecommendation(exercise, [
        session('2026-07-18', [set(0, 60, 10, 2), set(1, Number.NaN, 10, 2), set(2, 60, 10, 2)]),
        session('2026-07-20', [set(0, 60, 10, 2), set(1, 60, 10, 2), set(2, 60, 10, 2)]),
      ]),
    ).toBeNull()
  })

  it('does not recommend when reps max or set values are incomplete', () => {
    expect(
      getWeightIncreaseRecommendation({ ...exercise, repsMax: Number.NaN }, [
        session('2026-07-18', [set(0, 60, 10, 2), set(1, 60, 10, 2), set(2, 60, 10, 2)]),
        session('2026-07-20', [set(0, 60, 10, 2), set(1, 60, 10, 2), set(2, 60, 10, 2)]),
      ]),
    ).toBeNull()

    expect(
      getWeightIncreaseRecommendation(exercise, [
        session('2026-07-18', [set(0, 60, Number.NaN, 2), set(1, 60, 10, 2), set(2, 60, 10, 2)]),
        session('2026-07-20', [set(0, 60, 10, 2), set(1, 60, 10, 2), set(2, 60, 10, 2)]),
      ]),
    ).toBeNull()
  })

  it('uses the renamed pulley equipment for small weight jumps', () => {
    const recommendation = getWeightIncreaseRecommendation({ ...exercise, equipment: 'Maquina de polea' }, [
      session('2026-07-18', [set(0, 60, 10, 2), set(1, 60, 10, 2), set(2, 60, 10, 2)]),
      session('2026-07-20', [set(0, 62.5, 10, 2), set(1, 62.5, 11, 2), set(2, 62.5, 10, 2)]),
    ])

    expect(recommendation?.suggestedIncreaseLabel).toBe('+1 a +2 kg')
  })
})

const exercise: RoutineExercise = {
  assetKind: null,
  bundledAssetId: null,
  canonicalName: 'press-inclinado',
  createdAt: '2026-07-20T00:00:00.000Z',
  currentWeightKg: 60,
  customAssetId: null,
  dayId: 'day-1',
  equipment: 'Barra',
  loadMode: 'split',
  barWeightKg: 20,
  id: 'exercise-1',
  mainMuscle: 'Pecho',
  name: 'Press inclinado',
  order: 0,
  recommendedRir: 2,
  repsMax: 10,
  repsMin: 8,
  rest: '90 seg',
  restSeconds: 90,
  routineId: 'routine-1',
  sourceExerciseId: null,
  targetSets: 3,
  technicalNotes: '',
  updatedAt: '2026-07-20T00:00:00.000Z',
  warmupProtocol: '',
  warmupSets: 2,
}

function session(date: string, sets: ProgressionSession['sets']): ProgressionSession {
  return { date, sets }
}

function set(order: number, weightKg: number, reps: number, rir: number): ProgressionSession['sets'][number] {
  return { kind: 'main', order, reps, rir, weightKg }
}

function dropSet(order: number, weightKg: number, reps: number, rir: number): ProgressionSession['sets'][number] {
  return { kind: 'warmup', order, reps, rir, weightKg }
}

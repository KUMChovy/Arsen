import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { db } from '../../db/schema'
import type { RoutineExercise } from '../routine/types'
import { getLastSessionReferencesForDay, getPendingWorkoutSessions, getWeightIncreaseRecommendations } from './repository'

beforeEach(async () => { db.close(); await db.delete(); await db.open() })
afterEach(async () => { db.close(); await db.delete() })

it('finds unfinished sessions with saved work and excludes empty drafts', async () => {
  const base = { routineId: 'r', dayId: 'd', date: '2026-08-01', displayUnit: 'kg' as const, status: 'draft' as const, notes: '', createdAt: '2026-08-01', updatedAt: '2026-08-01' }
  await db.routines.add({ id: 'r', name: 'Rutina', isActive: true, createdAt: base.createdAt, updatedAt: base.updatedAt })
  await db.routineDays.bulkAdd([{ id: 'd', routineId: 'r', name: 'Día', description: '', order: 0, weekday: null, createdAt: base.createdAt, updatedAt: base.updatedAt }, { id: 'd2', routineId: 'r', name: 'Día 2', description: '', order: 1, weekday: null, createdAt: base.createdAt, updatedAt: base.updatedAt }])
  await db.workoutSessions.bulkAdd([{ ...base, id: 'active' }, { ...base, id: 'empty', dayId: 'd2' }])
  await db.exerciseLogs.add({ id: 'log', sessionId: 'active', routineExerciseId: 'e', state: 'in_progress', notes: '', snapshot: { name: 'Press', canonicalName: 'press', mainMuscle: 'Pecho', equipment: 'Barra', targetSets: 3, repsMin: 8, repsMax: 10, recommendedRir: 2, restSeconds: 90 }, createdAt: base.createdAt, updatedAt: base.updatedAt })
  await db.setLogs.add({ id: 'set', exerciseLogId: 'log', kind: 'main', order: 0, weightKg: 60, displayUnit: 'kg', reps: 8, rir: 2, createdAt: base.createdAt, updatedAt: base.updatedAt })
  expect((await getPendingWorkoutSessions()).map((session) => session.id)).toEqual(['active'])
})

it('does not offer a deleted routine or day as a resumable session', async () => {
  await db.workoutSessions.add({ id: 'old', routineId: 'deleted', dayId: 'deleted-day', date: '2026-08-01', displayUnit: 'kg', status: 'draft', notes: 'Nota guardada', createdAt: '2026-08-01', updatedAt: '2026-08-01' })
  expect(await getPendingWorkoutSessions()).toEqual([])
  expect(await db.workoutSessions.get('old')).toBeDefined()
})

it('uses the latest completed session through the requested date and ignores drafts', async () => {
  const now = '2026-12-02T10:00:00.000Z'
  const exercise = { id: 'e', routineId: 'r', dayId: 'd' } as RoutineExercise
  await db.routines.add({ id: 'r', name: 'Rutina', isActive: true, createdAt: now, updatedAt: now })
  await db.routineDays.add({ id: 'd', routineId: 'r', name: 'Día', description: '', order: 0, weekday: null, createdAt: now, updatedAt: now })
  await db.workoutSessions.bulkAdd([
    { id: 'previous', routineId: 'r', dayId: 'd', date: '2026-12-01', displayUnit: 'kg', status: 'completed', notes: '', createdAt: now, updatedAt: now },
    { id: 'today', routineId: 'r', dayId: 'd', date: '2026-12-02', displayUnit: 'kg', status: 'completed', notes: '', createdAt: now, updatedAt: now },
    { id: 'future', routineId: 'r', dayId: 'd', date: '2026-12-03', displayUnit: 'kg', status: 'completed', notes: '', createdAt: now, updatedAt: now },
  ])
  await db.exerciseLogs.bulkAdd([
    { id: 'previous-log', sessionId: 'previous', routineExerciseId: exercise.id, state: 'done', notes: '', snapshot: { name: 'Press', canonicalName: 'press', mainMuscle: 'Pecho', equipment: 'Barra', targetSets: 3, repsMin: 8, repsMax: 10, recommendedRir: 2, restSeconds: 90 }, createdAt: now, updatedAt: now },
    { id: 'today-log', sessionId: 'today', routineExerciseId: exercise.id, state: 'done', notes: '', snapshot: { name: 'Press', canonicalName: 'press', mainMuscle: 'Pecho', equipment: 'Barra', targetSets: 3, repsMin: 8, repsMax: 10, recommendedRir: 2, restSeconds: 90 }, createdAt: now, updatedAt: now },
    { id: 'future-log', sessionId: 'future', routineExerciseId: exercise.id, state: 'done', notes: '', snapshot: { name: 'Press', canonicalName: 'press', mainMuscle: 'Pecho', equipment: 'Barra', targetSets: 3, repsMin: 8, repsMax: 10, recommendedRir: 2, restSeconds: 90 }, createdAt: now, updatedAt: now },
  ])
  await db.setLogs.bulkAdd([
    { id: 'previous-set', exerciseLogId: 'previous-log', kind: 'main', order: 0, weightKg: 60, displayUnit: 'kg', reps: 10, rir: 2, createdAt: now, updatedAt: now },
    { id: 'today-set', exerciseLogId: 'today-log', kind: 'main', order: 0, weightKg: 72.5, displayUnit: 'kg', reps: 10, rir: 2, createdAt: now, updatedAt: now },
    { id: 'future-set', exerciseLogId: 'future-log', kind: 'main', order: 0, weightKg: 90, displayUnit: 'kg', reps: 10, rir: 2, createdAt: now, updatedAt: now },
  ])

  const latest = await getLastSessionReferencesForDay({ date: '2026-12-02', dayId: 'd', exercises: [exercise], routineId: 'r' })

  expect(latest.get(exercise.id)?.sets[0]?.set.weightKg).toBe(72.5)
  await db.workoutSessions.update('today', { status: 'draft' })
  const latestCompleted = await getLastSessionReferencesForDay({ date: '2026-12-02', dayId: 'd', exercises: [exercise], routineId: 'r' })
  expect(latestCompleted.get(exercise.id)?.sets[0]?.set.weightKg).toBe(60)
})

it('uses the user goals and completed sessions for weight increase recommendations', async () => {
  const now = '2026-12-02T10:00:00.000Z'
  const exercise = { id: 'e', routineId: 'r', dayId: 'd', targetSets: 3, repsMax: 10, recommendedRir: 2, equipment: 'Barra' } as RoutineExercise
  await db.workoutSessions.bulkAdd([
    { id: 'completed', routineId: 'r', dayId: 'd', date: '2026-12-01', displayUnit: 'kg', status: 'completed', notes: '', createdAt: now, updatedAt: now },
    { id: 'draft', routineId: 'r', dayId: 'd', date: '2026-12-02', displayUnit: 'kg', status: 'draft', notes: '', createdAt: now, updatedAt: now },
  ])
  await db.exerciseLogs.bulkAdd([
    { id: 'completed-log', sessionId: 'completed', routineExerciseId: exercise.id, state: 'done', notes: '', snapshot: { name: 'Press', canonicalName: 'press', mainMuscle: 'Pecho', equipment: 'Barra', targetSets: 3, repsMin: 8, repsMax: 10, recommendedRir: 2, restSeconds: 90 }, createdAt: now, updatedAt: now },
    { id: 'draft-log', sessionId: 'draft', routineExerciseId: exercise.id, state: 'done', notes: '', snapshot: { name: 'Press', canonicalName: 'press', mainMuscle: 'Pecho', equipment: 'Barra', targetSets: 3, repsMin: 8, repsMax: 10, recommendedRir: 2, restSeconds: 90 }, createdAt: now, updatedAt: now },
  ])
  await db.setLogs.bulkAdd([
    ...['completed-log', 'draft-log'].flatMap((exerciseLogId) => [0, 1, 2].map((order) => ({
      id: `${exerciseLogId}-${order}`,
      exerciseLogId,
      kind: 'main' as const,
      order,
      weightKg: 60,
      displayUnit: 'kg' as const,
      reps: 10,
      rir: 2,
      createdAt: now,
      updatedAt: now,
    }))),
  ])

  expect(await getWeightIncreaseRecommendations([exercise])).toEqual([])
  await db.workoutSessions.update('draft', { status: 'completed' })
  expect(await getWeightIncreaseRecommendations([exercise])).toHaveLength(1)
})

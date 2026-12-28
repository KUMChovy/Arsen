import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '../../db/schema'
import type { RoutineExercise } from '../routine/types'
import { addDropSet, applyLastCompletedSessionToRoutine, completeSessionForDay, deleteMainSet, deleteHistoricalExercise, deleteWorkoutSession, duplicateSessionAsDraft, ensureExerciseLog, getOrCreateSessionForDay, moveHistoricalSet, moveMainSetToExercise, registerMainSetForExercise, registerWarmupForExercise, saveMainSet, skipExercise, skipRoutineExerciseForDay, updateDropSet, updateExerciseNotesForDay, updateHistoricalSession, updateHistoricalSet, updateSessionExercisePlan, updateSessionNotesForDay, updateSetWithDrops } from './services'

async function resetDb() {
  db.close()
  await db.delete()
  await db.open()
}

describe('workout services snapshots', () => {
  beforeEach(async () => {
    await resetDb()
    const now = '2026-08-11T00:00:00.000Z'
    await db.routines.put({ id: 'routine-1', name: 'Rutina', isActive: true, createdAt: now, updatedAt: now })
    await db.routineDays.put({ id: 'day-1', routineId: 'routine-1', name: 'Día', description: '', weekday: null, order: 0, createdAt: now, updatedAt: now })
  })

  afterEach(async () => {
    vi.useRealTimers()
    db.close()
    await db.delete()
  })

  it('reuses one session when the same day is opened concurrently', async () => {
    const input = { date: '2026-08-11', dayId: 'day-1', displayUnit: 'kg' as const, routineId: 'routine-1' }
    const ids = await Promise.all([getOrCreateSessionForDay(input), getOrCreateSessionForDay(input)])
    expect(ids[0]).toBe(ids[1])
    expect(await db.workoutSessions.count()).toBe(1)
  })

  it('rejects an invalid calendar date before creating a session', async () => {
    await expect(getOrCreateSessionForDay({ date: '2026-02-30', dayId: 'day-1', displayUnit: 'kg', routineId: 'routine-1' })).rejects.toThrow()
    expect(await db.workoutSessions.count()).toBe(0)
  })

  it('rejects non-text notes and skip reasons without writing partial records', async () => {
    const exercise = routineExercise()
    const input = { date: '2026-08-11', dayId: 'day-1', displayUnit: 'kg' as const, routineId: 'routine-1' }
    await expect(updateSessionNotesForDay({ ...input, notes: 42 as unknown as string })).rejects.toThrow()
    await expect(updateExerciseNotesForDay({ ...input, exercise, notes: 42 as unknown as string })).rejects.toThrow()
    await expect(skipRoutineExerciseForDay({ ...input, exercise, reason: 42 as unknown as string })).rejects.toThrow()
    expect(await db.workoutSessions.count()).toBe(0)
    expect(await db.exerciseLogs.count()).toBe(0)
    const sessionId = await getOrCreateSessionForDay(input)
    const before = await db.workoutSessions.get(sessionId)
    await expect(updateHistoricalSession(sessionId, { ...input, notes: 42 as unknown as string })).rejects.toThrow()
    expect(await db.workoutSessions.get(sessionId)).toEqual(before)
  })

  it.each(['complete', 'notes'] as const)('rolls back a new session when its %s update fails', async (action) => {
    const spy = vi.spyOn(db.workoutSessions, 'update').mockRejectedValueOnce(new Error('falló el almacenamiento'))
    const input = { date: '2026-08-11', dayId: 'day-1', displayUnit: 'kg' as const, routineId: 'routine-1' }
    try {
      await expect(action === 'complete' ? completeSessionForDay(input) : updateSessionNotesForDay({ ...input, notes: 'Nota' })).rejects.toThrow()
      expect(await db.workoutSessions.count()).toBe(0)
    } finally {
      spy.mockRestore()
    }
  })

  it('rejects an invalid display unit before creating a session', async () => {
    await expect(getOrCreateSessionForDay({ date: '2026-08-11', dayId: 'day-1', displayUnit: 'oz' as 'kg', routineId: 'routine-1' })).rejects.toThrow()
    expect(await db.workoutSessions.count()).toBe(0)
  })

  it('does not create a session for a missing routine and day', async () => {
    await expect(getOrCreateSessionForDay({ date: '2026-08-11', dayId: 'missing-day', displayUnit: 'kg', routineId: 'missing-routine' })).rejects.toThrow()
    expect(await db.workoutSessions.count()).toBe(0)
  })

  it('applies the latest earlier completed day values from main sets only', async () => {
    const exercise = routineExercise()
    await db.routineExercises.put(exercise)
    const common = { date: '2026-08-10', dayId: exercise.dayId, displayUnit: 'kg' as const, exercise, routineId: exercise.routineId }
    await registerMainSetForExercise({ ...common, reps: 9, rir: 2, weightKg: 70, dropSet: { reps: 5, rir: 1, weightKg: 30 } })
    await registerMainSetForExercise({ ...common, reps: 11, rir: 1, weightKg: 75 })
    await completeSessionForDay(common)

    await applyLastCompletedSessionToRoutine({ date: '2026-08-11', dayId: exercise.dayId, routineId: exercise.routineId })

    expect(await db.routineExercises.get(exercise.id)).toMatchObject({ currentWeightKg: 75, targetSets: 3, repsMin: 8, repsMax: 10, recommendedRir: 2 })
  })

  it('ignores sessions from another routine or day, later dates, and drafts', async () => {
    const exercise = routineExercise()
    await db.routineExercises.put(exercise)
    const old = { date: '2026-08-08', dayId: exercise.dayId, displayUnit: 'kg' as const, exercise, routineId: exercise.routineId }
    await registerMainSetForExercise({ ...old, reps: 8, rir: 2, weightKg: 50 })
    await completeSessionForDay(old)
    const draft = { ...old, date: '2026-08-10' }
    await registerMainSetForExercise({ ...draft, reps: 10, rir: 2, weightKg: 80 })
    const otherDay = { ...old, dayId: 'day-2', date: '2026-08-10' }
    await db.routineDays.add({ id: 'day-2', routineId: exercise.routineId, name: 'Día 2', description: '', weekday: null, order: 1, createdAt: exercise.createdAt, updatedAt: exercise.updatedAt })
    const otherDayExercise = routineExercise({ id: 'exercise-day-2', dayId: 'day-2' })
    await db.routineExercises.put(otherDayExercise)
    await registerMainSetForExercise({ ...otherDay, exercise: otherDayExercise, reps: 12, rir: 1, weightKg: 90 })
    await completeSessionForDay(otherDay)
    await db.routines.add({ id: 'routine-2', name: 'Otra rutina', isActive: false, createdAt: exercise.createdAt, updatedAt: exercise.updatedAt })
    await db.routineDays.add({ id: 'day-3', routineId: 'routine-2', name: 'Otro día', description: '', weekday: null, order: 0, createdAt: exercise.createdAt, updatedAt: exercise.updatedAt })
    const otherRoutineExercise = routineExercise({ id: 'exercise-routine-2', routineId: 'routine-2', dayId: 'day-3' })
    await db.routineExercises.put(otherRoutineExercise)
    const otherRoutine = { ...old, routineId: 'routine-2', dayId: 'day-3', date: '2026-08-10', exercise: otherRoutineExercise }
    await registerMainSetForExercise({ ...otherRoutine, reps: 13, rir: 1, weightKg: 95 })
    await completeSessionForDay(otherRoutine)
    const future = { ...old, date: '2026-08-12' }
    await registerMainSetForExercise({ ...future, reps: 14, rir: 1, weightKg: 100 })
    await completeSessionForDay(future)

    await applyLastCompletedSessionToRoutine({ date: '2026-08-11', dayId: exercise.dayId, routineId: exercise.routineId })

    expect(await db.routineExercises.get(exercise.id)).toMatchObject({ currentWeightKg: 50, targetSets: 3, repsMin: 8, repsMax: 10, recommendedRir: 2 })
  })

  it('preserves routine values when the latest completed session has no valid main-set data', async () => {
    const exercise = routineExercise()
    await db.routineExercises.put(exercise)
    const input = { date: '2026-08-10', dayId: exercise.dayId, displayUnit: 'kg' as const, routineId: exercise.routineId }
    const sessionId = await getOrCreateSessionForDay(input)
    const logId = await ensureExerciseLog(sessionId, exercise)
    await db.setLogs.add({ id: 'invalid-main', exerciseLogId: logId, kind: 'main', order: 0, weightKg: -1, displayUnit: 'kg', reps: 0, rir: 0, createdAt: exercise.createdAt, updatedAt: exercise.updatedAt })
    await completeSessionForDay(input)

    await applyLastCompletedSessionToRoutine({ date: '2026-08-11', dayId: exercise.dayId, routineId: exercise.routineId })

    expect(await db.routineExercises.get(exercise.id)).toMatchObject({ currentWeightKg: 60, targetSets: 3, repsMin: 8, repsMax: 10 })
  })

  it('updates from saved history when today has a draft and preserves its snapshot', async () => {
    const exercise = routineExercise()
    await db.routineExercises.put(exercise)
    const previous = { date: '2026-08-10', dayId: exercise.dayId, displayUnit: 'kg' as const, exercise, routineId: exercise.routineId }
    await registerMainSetForExercise({ ...previous, reps: 12, rir: 1, weightKg: 80 })
    await completeSessionForDay(previous)
    const current = { date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg' as const, routineId: exercise.routineId }
    await getOrCreateSessionForDay(current)
    const snapshot = (await db.workoutSessions.where('[date+dayId]').equals([current.date, current.dayId]).first())?.sessionExercises

    await applyLastCompletedSessionToRoutine(current)

    expect(await db.routineExercises.get(exercise.id)).toMatchObject({ currentWeightKg: 80, targetSets: 3, repsMin: 8, repsMax: 10, recommendedRir: 2 })
    expect((await db.workoutSessions.where('[date+dayId]').equals([current.date, current.dayId]).first())?.sessionExercises).toEqual(snapshot)
  })

  it('updates immediately from a completed session on the requested date', async () => {
    const exercise = routineExercise()
    await db.routineExercises.put(exercise)
    const today = { date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg' as const, exercise, routineId: exercise.routineId }
    await registerMainSetForExercise({ ...today, reps: 9, rir: 1, weightKg: 77.5 })
    await completeSessionForDay(today)

    await applyLastCompletedSessionToRoutine({ date: today.date, dayId: today.dayId, routineId: today.routineId })

    expect(await db.routineExercises.get(exercise.id)).toMatchObject({ currentWeightKg: 77.5, targetSets: 3, repsMin: 8, repsMax: 10, recommendedRir: 2 })
  })

  it('refreshes only routine weight when a completed historical set is edited', async () => {
    const exercise = routineExercise({ currentWeightKg: 60, targetSets: 4, repsMin: 6, repsMax: 9, recommendedRir: 3 })
    await db.routineExercises.put(exercise)
    const input = { date: '2026-08-10', dayId: exercise.dayId, displayUnit: 'kg' as const, exercise, routineId: exercise.routineId }
    const logged = await registerMainSetForExercise({ ...input, reps: 10, rir: 1, weightKg: 70 })
    await completeSessionForDay(input)
    await applyLastCompletedSessionToRoutine({ date: '2026-08-11', dayId: exercise.dayId, routineId: exercise.routineId })

    await updateHistoricalSet({ setLogId: logged.setLogId, reps: 10, rir: 1, weightKg: 82.5 })

    expect(await db.routineExercises.get(exercise.id)).toMatchObject({ currentWeightKg: 82.5, targetSets: 4, repsMin: 6, repsMax: 9, recommendedRir: 3 })
  })

  it('does not rewrite unchanged derived routine values', async () => {
    const exercise = routineExercise({ currentWeightKg: 70, targetSets: 1, repsMin: 8, repsMax: 8 })
    await db.routineExercises.put(exercise)
    const input = { date: '2026-08-10', dayId: exercise.dayId, displayUnit: 'kg' as const, exercise, routineId: exercise.routineId }
    await registerMainSetForExercise({ ...input, reps: 8, rir: 2, weightKg: 70 })
    await completeSessionForDay(input)

    await applyLastCompletedSessionToRoutine({ date: '2026-08-11', dayId: exercise.dayId, routineId: exercise.routineId })

    expect(await db.routineExercises.get(exercise.id)).toEqual(exercise)
  })

  it('rejects a main set whose exercise log does not exist', async () => {
    await expect(saveMainSet({ exerciseLogId: 'missing', weightKg: 20, reps: 8, rir: 1, displayUnit: 'kg' })).rejects.toThrow()
    expect(await db.setLogs.count()).toBe(0)
  })

  it('rejects extreme loads and repetitions before persisting a workout', async () => {
    const exercise = routineExercise()
    const input = { date: '2026-08-11', dayId: 'day-1', displayUnit: 'kg' as const, routineId: 'routine-1', exercise, reps: 8, rir: 1, weightKg: Number.MAX_VALUE }
    await expect(registerMainSetForExercise(input)).rejects.toThrow()
    await expect(registerWarmupForExercise({ ...input, weightKg: 20, reps: Number.MAX_SAFE_INTEGER + 1 })).rejects.toThrow()
    expect(await db.workoutSessions.count()).toBe(0)
    const registered = await registerMainSetForExercise({ ...input, weightKg: 20 })
    const before = await db.setLogs.get(registered.setLogId)
    await expect(updateHistoricalSet({ setLogId: registered.setLogId, weightKg: Number.MAX_VALUE, reps: 8, rir: 1 })).rejects.toThrow()
    await expect(addDropSet({ setLogId: registered.setLogId, weightKg: 20, reps: Number.MAX_SAFE_INTEGER + 1, rir: 1, displayUnit: 'kg' })).rejects.toThrow()
    expect(await db.setLogs.get(registered.setLogId)).toEqual(before)
    expect(await db.dropSetLogs.count()).toBe(0)
  })

  it('does not append a set beyond the safe integer order', async () => {
    const exercise = routineExercise()
    const registered = await registerMainSetForExercise({ date: '2026-08-11', dayId: 'day-1', displayUnit: 'kg', routineId: 'routine-1', exercise, reps: 8, rir: 1, weightKg: 20 })
    await db.setLogs.update(registered.setLogId, { order: Number.MAX_SAFE_INTEGER })
    await expect(saveMainSet({ exerciseLogId: registered.exerciseLogId, displayUnit: 'kg', reps: 8, rir: 1, weightKg: 20 })).rejects.toThrow()
    expect(await db.setLogs.count()).toBe(1)
  })

  it('rejects an exercise log when its session is missing', async () => {
    await expect(ensureExerciseLog('missing', routineExercise())).rejects.toThrow()
    expect(await db.exerciseLogs.count()).toBe(0)
  })

  it('rejects an invalid exercise snapshot without creating a log', async () => {
    const sessionId = await getOrCreateSessionForDay({ date: '2026-08-11', dayId: 'day-1', displayUnit: 'kg', routineId: 'routine-1' })
    await expect(ensureExerciseLog(sessionId, routineExercise({ targetSets: 0 }))).rejects.toThrow()
    expect(await db.exerciseLogs.count()).toBe(0)
  })

  it('does not create a session or snapshot for a missing custom image', async () => {
    const exercise = routineExercise({ customAssetId: 'missing-image' })
    await expect(registerMainSetForExercise({ date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg', exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 20 })).rejects.toThrow()
    expect(await db.workoutSessions.count()).toBe(0)
    expect(await db.exerciseLogs.count()).toBe(0)
  })

  it.each(['main', 'warmup', 'skip', 'notes'] as const)('rejects %s for an exercise from a different day', async (action) => {
    const exercise = routineExercise({ dayId: 'different-day' })
    const input = { date: '2026-08-11', dayId: 'day-1', displayUnit: 'kg' as const, exercise, routineId: 'routine-1' }
    const operation = action === 'main' ? registerMainSetForExercise({ ...input, weightKg: 20, reps: 8, rir: 1 })
      : action === 'warmup' ? registerWarmupForExercise({ ...input, weightKg: 20, reps: 8, rir: 1 })
      : action === 'skip' ? skipRoutineExerciseForDay(input)
      : updateExerciseNotesForDay({ ...input, notes: 'Nota' })
    await expect(operation).rejects.toThrow()
    expect(await db.workoutSessions.count()).toBe(0)
  })

  it('does not create an omission for a missing session', async () => {
    await expect(skipExercise('missing', 'exercise')).rejects.toThrow()
    expect(await db.skipLogs.count()).toBe(0)
  })

  it('does not omit an exercise absent from the session', async () => {
    const sessionId = await getOrCreateSessionForDay({ date: '2026-08-11', dayId: 'day-1', displayUnit: 'kg', routineId: 'routine-1' })
    await expect(skipExercise(sessionId, 'missing')).rejects.toThrow()
    expect(await db.skipLogs.count()).toBe(0)
  })

  it('rolls back the session and exercise log if saving an omission fails', async () => {
    const exercise = routineExercise()
    const spy = vi.spyOn(db.skipLogs, 'add').mockRejectedValueOnce(new Error('falló el almacenamiento'))
    try {
      await expect(skipRoutineExerciseForDay({ date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg', routineId: exercise.routineId, exercise })).rejects.toThrow()
      expect(await db.workoutSessions.count()).toBe(0)
      expect(await db.exerciseLogs.count()).toBe(0)
    } finally {
      spy.mockRestore()
    }
  })

  it('rejects an invalid main set without changing existing sets', async () => {
    const exercise = routineExercise()
    const created = await registerMainSetForExercise({ date: '2026-08-10', dayId: exercise.dayId, displayUnit: 'kg', exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 60 })
    await expect(saveMainSet({ exerciseLogId: created.exerciseLogId, weightKg: -1, reps: 8, rir: 1, displayUnit: 'kg' })).rejects.toThrow()
    expect(await db.setLogs.count()).toBe(1)
  })

  it('appends a main set after an order gap', async () => {
    const exercise = routineExercise()
    const created = await registerMainSetForExercise({ date: '2026-08-10', dayId: exercise.dayId, displayUnit: 'kg', exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 60 })
    await db.setLogs.update(created.setLogId, { order: 3 })
    const next = await saveMainSet({ exerciseLogId: created.exerciseLogId, weightKg: 20, reps: 8, rir: 1, displayUnit: 'kg' })
    expect(next.order).toBe(4)
  })

  it('appends a warmup after an order gap without duplicating an existing order', async () => {
    const exercise = routineExercise()
    const input = { date: '2026-08-10', dayId: exercise.dayId, displayUnit: 'kg' as const, exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 20 }
    const first = await registerWarmupForExercise(input)
    await db.setLogs.update(first.setLogId, { order: 1 })
    const next = await registerWarmupForExercise(input)
    expect((await db.setLogs.get(next.setLogId))?.order).toBe(2)
  })

  it('rejects an invalid exercise in a session plan without creating a session', async () => {
    const exercise = routineExercise({ targetSets: 0 })
    await expect(updateSessionExercisePlan({ date: '2026-08-10', dayId: exercise.dayId, displayUnit: 'kg', exercises: [exercise], routineId: exercise.routineId })).rejects.toThrow()
    expect(await db.workoutSessions.count()).toBe(0)
  })

  it('rejects a session plan referencing a missing custom image', async () => {
    const exercise = routineExercise({ customAssetId: 'missing-image' })
    await expect(updateSessionExercisePlan({ date: '2026-08-10', dayId: exercise.dayId, displayUnit: 'kg', exercises: [exercise], routineId: exercise.routineId })).rejects.toThrow()
    expect(await db.workoutSessions.count()).toBe(0)
  })

  it('moves a main set after the highest existing destination order', async () => {
    const source = routineExercise()
    const destination = routineExercise({ id: 'destination', order: 1 })
    await db.routineExercises.bulkPut([source, destination])
    const base = { date: '2026-08-10', dayId: source.dayId, displayUnit: 'kg' as const, reps: 8, rir: 1, routineId: source.routineId, weightKg: 20 }
    const first = await registerMainSetForExercise({ ...base, exercise: source })
    const second = await registerMainSetForExercise({ ...base, exercise: destination })
    await db.setLogs.update(second.setLogId, { order: 1 })
    await moveMainSetToExercise(first.setLogId, destination.id)
    expect(await db.setLogs.get(first.setLogId)).toMatchObject({ exerciseLogId: second.exerciseLogId, order: 2 })
  })

  it('moves only the selected set and its drops to a different date', async () => {
    const exercise = routineExercise()
    await db.routineExercises.put(exercise)
    const input = { date: '2026-08-10', dayId: exercise.dayId, displayUnit: 'kg' as const, exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 20 }
    const source = await registerMainSetForExercise(input)
    const other = await registerMainSetForExercise(input)
    const dropId = await addDropSet({ setLogId: source.setLogId, displayUnit: 'kg', reps: 5, rir: 1, weightKg: 10 })
    await moveHistoricalSet({ sessionId: source.sessionId, setLogId: source.setLogId, routineExerciseId: exercise.id, routineId: exercise.routineId, dayId: exercise.dayId, date: '2026-08-11', weightKg: 25, reps: 9, rir: 2 })
    const moved = (await db.setLogs.get(source.setLogId))!
    const targetLog = (await db.exerciseLogs.get(moved.exerciseLogId))!
    expect(targetLog.sessionId).not.toBe(source.sessionId)
    expect((await db.workoutSessions.get(targetLog.sessionId))?.date).toBe('2026-08-11')
    expect((await db.workoutSessions.get(source.sessionId))?.date).toBe('2026-08-10')
    expect((await db.setLogs.get(other.setLogId))?.exerciseLogId).toBe(source.exerciseLogId)
    expect(moved).toMatchObject({ weightKg: 25, reps: 9, rir: 2 })
    expect((await db.dropSetLogs.get(dropId))?.setLogId).toBe(source.setLogId)
  })

  it('rolls back the destination session and move when editing fails', async () => {
    const exercise = routineExercise()
    await db.routineExercises.put(exercise)
    const source = await registerMainSetForExercise({ date: '2026-08-10', dayId: exercise.dayId, displayUnit: 'kg', exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 20 })
    const before = await db.setLogs.get(source.setLogId)
    const spy = vi.spyOn(db.setLogs, 'update').mockRejectedValueOnce(new Error('falló el almacenamiento'))
    try {
      await expect(moveHistoricalSet({ sessionId: source.sessionId, setLogId: source.setLogId, routineExerciseId: exercise.id, routineId: exercise.routineId, dayId: exercise.dayId, date: '2026-08-11', weightKg: 25, reps: 9, rir: 2 })).rejects.toThrow()
      expect(await db.setLogs.get(source.setLogId)).toEqual(before)
      expect(await db.workoutSessions.count()).toBe(1)
      expect(await db.exerciseLogs.count()).toBe(1)
    } finally { spy.mockRestore() }
  })

  it('reuses an existing destination session and appends the set', async () => {
    const exercise = routineExercise()
    await db.routineExercises.put(exercise)
    const base = { dayId: exercise.dayId, displayUnit: 'kg' as const, exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 20 }
    const source = await registerMainSetForExercise({ ...base, date: '2026-08-10' })
    const target = await registerMainSetForExercise({ ...base, date: '2026-08-11' })
    const targetId = await moveHistoricalSet({ sessionId: source.sessionId, setLogId: source.setLogId, routineExerciseId: exercise.id, routineId: exercise.routineId, dayId: exercise.dayId, date: '2026-08-11', weightKg: 30, reps: 7, rir: 1 })
    expect(targetId).toBe(target.sessionId)
    expect(await db.setLogs.get(source.setLogId)).toMatchObject({ exerciseLogId: target.exerciseLogId, order: 1, weightKg: 30 })
    expect(await db.workoutSessions.count()).toBe(2)
  })

  it('rolls back a move when updating exercise state fails', async () => {
    const source = routineExercise()
    const destination = routineExercise({ id: 'destination', order: 1 })
    await db.routineExercises.bulkPut([source, destination])
    const first = await registerMainSetForExercise({ date: '2026-08-10', dayId: source.dayId, displayUnit: 'kg', exercise: source, reps: 8, rir: 1, routineId: source.routineId, weightKg: 20 })
    const before = await db.setLogs.get(first.setLogId)
    const spy = vi.spyOn(db.exerciseLogs, 'update').mockRejectedValueOnce(new Error('falló el almacenamiento'))
    try {
      await expect(moveMainSetToExercise(first.setLogId, destination.id)).rejects.toThrow()
      expect(await db.setLogs.get(first.setLogId)).toEqual(before)
      expect(await db.exerciseLogs.where('sessionId').equals(first.sessionId).count()).toBe(1)
    } finally {
      spy.mockRestore()
    }
  })

  it('assigns distinct orders to concurrent drop sets', async () => {
    const exercise = routineExercise()
    const created = await registerMainSetForExercise({ date: '2026-08-10', dayId: exercise.dayId, displayUnit: 'kg', exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 60 })
    const input = { setLogId: created.setLogId, weightKg: 20, reps: 8, rir: 1, displayUnit: 'kg' as const }
    await Promise.all([addDropSet(input), addDropSet(input)])
    expect((await db.dropSetLogs.toArray()).map((drop) => drop.order).sort()).toEqual([0, 1])
  })

  it('rejects a drop set with an invalid display unit', async () => {
    const exercise = routineExercise()
    const created = await registerMainSetForExercise({ date: '2026-08-10', dayId: exercise.dayId, displayUnit: 'kg', exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 60 })
    await expect(addDropSet({ setLogId: created.setLogId, weightKg: 20, reps: 8, rir: 1, displayUnit: 'oz' as 'kg' })).rejects.toThrow()
    expect(await db.dropSetLogs.count()).toBe(0)
  })

  it('does not copy health data to a duplicated session on a different date', async () => {
    const exercise = routineExercise()
    const source = await registerMainSetForExercise({ date: '2026-08-10', dayId: exercise.dayId, displayUnit: 'kg', exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 60 })
    const now = '2026-08-10T20:00:00.000Z'
    const health = { syncedAt: now, day: { rangeStart: now, rangeEnd: now, metrics: { activeCaloriesKcal: null, heartRateAvgBpm: null, heartRateMaxBpm: null, heartRateMinBpm: null, oxygenSaturationAvgPercent: null, steps: 100 } } }
    await db.workoutSessions.update(source.sessionId, { health, healthHistory: [{ ...health, sourceDate: '2026-08-09' }] })
    const duplicate = await duplicateSessionAsDraft({ sourceSessionId: source.sessionId, targetDate: '2026-08-11' })
    expect((await db.workoutSessions.get(duplicate.sessionId))?.health).toBeUndefined()
    expect((await db.workoutSessions.get(duplicate.sessionId))?.healthHistory).toBeUndefined()
    expect((await db.workoutSessions.get(source.sessionId))?.health?.day.metrics.steps).toBe(100)
  })

  it('allows only one concurrent duplication into the same date and day', async () => {
    const exercise = routineExercise()
    const source = await registerMainSetForExercise({ date: '2026-08-10', dayId: exercise.dayId, displayUnit: 'kg', exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 60 })
    const results = await Promise.allSettled([
      duplicateSessionAsDraft({ sourceSessionId: source.sessionId, targetDate: '2026-08-11' }),
      duplicateSessionAsDraft({ sourceSessionId: source.sessionId, targetDate: '2026-08-11' }),
    ])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(await db.workoutSessions.where('[date+dayId]').equals(['2026-08-11', exercise.dayId]).count()).toBe(1)
  })

  it('rejects duplicating a session to an invalid calendar date', async () => {
    const exercise = routineExercise()
    const source = await registerMainSetForExercise({ date: '2026-08-10', dayId: exercise.dayId, displayUnit: 'kg', exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 60 })
    await expect(duplicateSessionAsDraft({ sourceSessionId: source.sessionId, targetDate: '2026-02-30' })).rejects.toThrow()
    expect(await db.workoutSessions.count()).toBe(1)
  })

  it('captures the planned exercises and context without changing the planned weight when recording a set', async () => {
    const exercise = routineExercise()
    await db.routineExercises.put(exercise)
    await db.routines.put({ id: exercise.routineId, name: 'Original', isActive: true, createdAt: exercise.createdAt, updatedAt: exercise.updatedAt })
    await db.routineDays.put({ id: exercise.dayId, routineId: exercise.routineId, name: 'Día original', description: '', weekday: null, order: 0, createdAt: exercise.createdAt, updatedAt: exercise.updatedAt })
    const result = await registerMainSetForExercise({ date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg', exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 70 })
    await db.routineExercises.update(exercise.id, { targetSets: 9 })
    expect(await db.workoutSessions.get(result.sessionId)).toMatchObject({ routineName: 'Original', dayName: 'Día original', sessionExercises: [{ id: exercise.id, targetSets: 3 }] })
    expect((await db.routineExercises.get(exercise.id))?.currentWeightKg).toBe(60)
  })

  it('rejects a session request for an existing day owned by another routine', async () => {
    const exercise = routineExercise()
    await registerMainSetForExercise({ date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg', exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 60 })
    await expect(getOrCreateSessionForDay({ date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg', routineId: 'otra' })).rejects.toThrow()
  })

  it('does not persist any part of a set when its drop set is invalid', async () => {
    const exercise = routineExercise()
    await db.routineExercises.put(exercise)

    await expect(registerMainSetForExercise({
      date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg', exercise,
      reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 70,
      dropSet: { reps: 0, rir: 1, weightKg: 40 },
    })).rejects.toThrow()

    expect(await db.setLogs.count()).toBe(0)
    expect(await db.workoutSessions.count()).toBe(0)
    expect(await db.exerciseLogs.count()).toBe(0)
    expect((await db.routineExercises.get(exercise.id))?.currentWeightKg).toBe(60)
  })

  it('rejects a negative RIR in a drop set without saving the main set', async () => {
    const exercise = routineExercise()
    await expect(registerMainSetForExercise({ date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg', exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 60, dropSet: { reps: 5, rir: -1, weightKg: 40 } })).rejects.toThrow()
    expect(await db.setLogs.count()).toBe(0)
  })

  it('clears the skip record when a skipped exercise receives a main set', async () => {
    const exercise = routineExercise()
    const common = { date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg' as const, exercise, routineId: exercise.routineId }
    await skipRoutineExerciseForDay(common)
    const registered = await registerMainSetForExercise({ ...common, reps: 8, rir: 1, weightKg: 60 })
    expect(await db.skipLogs.where('sessionId').equals(registered.sessionId).count()).toBe(0)
    expect((await db.exerciseLogs.get(registered.exerciseLogId))?.state).toBe('in_progress')
  })

  it('does not create duplicate skip records for repeated omission', async () => {
    const exercise = routineExercise()
    const common = { date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg' as const, exercise, routineId: exercise.routineId }
    const sessionId = await skipRoutineExerciseForDay(common)
    await skipRoutineExerciseForDay(common)
    expect(await db.skipLogs.where('sessionId').equals(sessionId).count()).toBe(1)
  })

  it('persists exercise notes without changing the routine instructions', async () => {
    const exercise = routineExercise({ technicalNotes: 'Controla el descenso' })
    await db.routineExercises.put(exercise)
    await updateExerciseNotesForDay({ date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg', exercise, notes: 'Buena técnica', routineId: exercise.routineId })
    expect((await db.exerciseLogs.toArray())[0]?.notes).toBe('Buena técnica')
    expect((await db.routineExercises.get(exercise.id))?.technicalNotes).toBe('Controla el descenso')
  })

  it('records warmups without advancing the exercise or changing its reference weight', async () => {
    const exercise = routineExercise()
    await db.routineExercises.put(exercise)
    const result = await registerWarmupForExercise({ date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg', exercise, reps: 10, rir: 3, routineId: exercise.routineId, weightKg: 30 })
    expect(await db.setLogs.get(result.setLogId)).toMatchObject({ kind: 'warmup', reps: 10, weightKg: 30 })
    expect((await db.exerciseLogs.get(result.exerciseLogId))?.state).toBe('pending')
    expect((await db.routineExercises.get(exercise.id))?.currentWeightKg).toBe(60)
    expect((await db.workoutSessions.get(result.sessionId))?.startedAt).toBeNull()
  })

  it('preserves the skipped state when a warmup is corrected', async () => {
    const exercise = routineExercise()
    const common = { date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg' as const, exercise, routineId: exercise.routineId }
    const warmup = await registerWarmupForExercise({ ...common, reps: 10, rir: 3, weightKg: 30 })
    await skipRoutineExerciseForDay(common)
    await updateHistoricalSet({ setLogId: warmup.setLogId, reps: 8, rir: 3, weightKg: 30 })
    expect((await db.exerciseLogs.get(warmup.exerciseLogId))?.state).toBe('skipped')
  })

  it('keeps a manually completed session completed when a set is corrected', async () => {
    const exercise = routineExercise()
    await db.routineExercises.put(exercise)
    const result = await registerMainSetForExercise({ date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg', exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 60 })
    await completeSessionForDay({ date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg', routineId: exercise.routineId })
    await updateHistoricalSet({ setLogId: result.setLogId, reps: 9, rir: 1, weightKg: 60 })
    expect((await db.workoutSessions.get(result.sessionId))?.status).toBe('completed')
  })

  it('does not reopen a legacy completed session whose completion origin is unknown', async () => {
    const exercise = routineExercise()
    await db.routineExercises.put(exercise)
    const result = await registerMainSetForExercise({ date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg', exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 60 })
    await db.workoutSessions.update(result.sessionId, { status: 'completed', completedAt: '2026-08-11T12:00:00.000Z' })
    await updateHistoricalSet({ setLogId: result.setLogId, reps: 9, rir: 1, weightKg: 60 })
    expect((await db.workoutSessions.get(result.sessionId))?.status).toBe('completed')
  })

  it('stores a reordered session plan without changing the routine', async () => {
    const first = routineExercise()
    const second = routineExercise({ id: 'exercise-2', order: 1, name: 'Remo' })
    await db.routineExercises.bulkPut([first, second])
    const sessionId = await updateSessionExercisePlan({ date: '2026-08-11', dayId: first.dayId, displayUnit: 'kg', exercises: [second, first], routineId: first.routineId })
    expect((await db.workoutSessions.get(sessionId))?.sessionExercises?.map((exercise) => exercise.id)).toEqual(['exercise-2', 'exercise-1'])
    expect((await db.routineExercises.orderBy('[dayId+order]').toArray()).map((exercise) => exercise.id)).toEqual(['exercise-1', 'exercise-2'])
  })

  it('records an occasional exercise without creating or changing a routine exercise', async () => {
    const original = routineExercise()
    const extra = routineExercise({ id: 'session-extra', name: 'Remo', canonicalName: 'remo' })
    await db.routineExercises.put(original)
    const common = { date: '2026-08-11', dayId: original.dayId, displayUnit: 'kg' as const, routineId: original.routineId }
    await updateSessionExercisePlan({ ...common, exercises: [original, extra] })
    const result = await registerMainSetForExercise({ ...common, exercise: extra, reps: 10, rir: 2, weightKg: 30 })
    expect(await db.routineExercises.count()).toBe(1)
    expect((await db.routineExercises.get(original.id))?.currentWeightKg).toBe(60)
    expect((await db.exerciseLogs.get(result.exerciseLogId))?.snapshot.name).toBe('Remo')
  })

  it('uses the session plan when deciding whether all exercises are completed', async () => {
    const first = routineExercise({ targetSets: 1 })
    const omittedFromPlan = routineExercise({ id: 'exercise-2', order: 1 })
    await db.routineExercises.bulkPut([first, omittedFromPlan])
    const sessionId = await updateSessionExercisePlan({ date: '2026-08-11', dayId: first.dayId, displayUnit: 'kg', exercises: [first], routineId: first.routineId })
    await registerMainSetForExercise({ date: '2026-08-11', dayId: first.dayId, displayUnit: 'kg', exercise: first, reps: 8, rir: 1, routineId: first.routineId, weightKg: 60 })
    expect((await db.workoutSessions.get(sessionId))?.status).toBe('completed')
  })

  it('allows adding a session exercise after automatic completion without changing a manual completion', async () => {
    const first = routineExercise({ targetSets: 1 })
    const extra = routineExercise({ id: 'session-exercise-2', name: 'Remo' })
    await db.routineExercises.put(first)
    const result = await registerMainSetForExercise({ date: '2026-08-11', dayId: first.dayId, displayUnit: 'kg', exercise: first, reps: 8, rir: 1, routineId: first.routineId, weightKg: 60 })
    expect((await db.workoutSessions.get(result.sessionId))?.status).toBe('completed')
    await updateSessionExercisePlan({ date: '2026-08-11', dayId: first.dayId, displayUnit: 'kg', exercises: [first, extra], routineId: first.routineId })
    expect((await db.workoutSessions.get(result.sessionId))?.status).toBe('draft')
    await completeSessionForDay({ date: '2026-08-11', dayId: first.dayId, displayUnit: 'kg', routineId: first.routineId })
    await expect(updateSessionExercisePlan({ date: '2026-08-11', dayId: first.dayId, displayUnit: 'kg', exercises: [first], routineId: first.routineId })).rejects.toThrow()
  })

  it('stores Sinful Shell bundled image data in the exercise log snapshot', async () => {
    const exercise = routineExercise({
      bundledAssetId: 'press-inclinado--pecho',
      canonicalName: 'press-inclinado',
      mainMuscle: 'Pecho',
      name: 'Press inclinado',
    })

    const sessionId = await getOrCreateSessionForDay({ date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg', routineId: exercise.routineId })
    const logId = await ensureExerciseLog(sessionId, exercise)

    await db.routineExercises.put({
      ...exercise,
      bundledAssetId: 'press-plano--pecho',
      name: 'Press plano editado',
      updatedAt: '2026-08-11T00:00:00.000Z',
    })

    await expect(db.exerciseLogs.get(logId)).resolves.toMatchObject({
      snapshot: {
        bundledAssetId: 'press-inclinado--pecho',
        canonicalName: 'press-inclinado',
        customAssetId: null,
        mainMuscle: 'Pecho',
        name: 'Press inclinado',
      },
    })
  })

  it('captures the first and last registered exercise times and completion time', async () => {
    const exercise = routineExercise()
    await db.routineExercises.put(exercise)

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-08-11T16:42:00.000Z'))
    const first = await registerMainSetForExercise({
      date: '2026-08-11',
      dayId: exercise.dayId,
      displayUnit: 'kg',
      exercise,
      reps: 8,
      rir: 1,
      routineId: exercise.routineId,
      weightKg: 60,
    })

    vi.setSystemTime(new Date('2026-08-11T18:30:00.000Z'))
    await registerMainSetForExercise({
      date: '2026-08-11',
      dayId: exercise.dayId,
      displayUnit: 'kg',
      exercise,
      reps: 7,
      rir: 1,
      routineId: exercise.routineId,
      weightKg: 62.5,
    })

    vi.setSystemTime(new Date('2026-08-11T18:40:00.000Z'))
    await completeSessionForDay({
      date: '2026-08-11',
      dayId: exercise.dayId,
      displayUnit: 'kg',
      routineId: exercise.routineId,
    })

    await expect(db.workoutSessions.get(first.sessionId)).resolves.toMatchObject({
      completedAt: '2026-08-11T18:40:00.000Z',
      lastExerciseAt: '2026-08-11T18:30:00.000Z',
      startedAt: '2026-08-11T16:42:00.000Z',
    })
  })

  it('recomputes the health interval after deleting the latest main set', async () => {
    const exercise = routineExercise()
    await db.routineExercises.put(exercise)

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-08-11T16:42:00.000Z'))
    const first = await registerMainSetForExercise({
      date: '2026-08-11',
      dayId: exercise.dayId,
      displayUnit: 'kg',
      exercise,
      reps: 8,
      rir: 1,
      routineId: exercise.routineId,
      weightKg: 60,
    })

    vi.setSystemTime(new Date('2026-08-11T18:30:00.000Z'))
    const second = await registerMainSetForExercise({
      date: '2026-08-11',
      dayId: exercise.dayId,
      displayUnit: 'kg',
      exercise,
      reps: 7,
      rir: 1,
      routineId: exercise.routineId,
      weightKg: 62.5,
    })

    await deleteMainSet(second.setLogId)

    await expect(db.workoutSessions.get(first.sessionId)).resolves.toMatchObject({
      lastExerciseAt: '2026-08-11T16:42:00.000Z',
      startedAt: '2026-08-11T16:42:00.000Z',
    })
  })

  it('updates a historical session atomically and keeps its exercise ownership intact', async () => {
    const exercise = routineExercise()
    await db.routineExercises.put(exercise)
    await db.routines.put({ createdAt: exercise.createdAt, id: exercise.routineId, isActive: true, name: 'Rutina', updatedAt: exercise.updatedAt })
    await db.routineDays.put({ createdAt: exercise.createdAt, description: '', id: exercise.dayId, name: 'Día', order: 0, routineId: exercise.routineId, updatedAt: exercise.updatedAt, weekday: null })
    const registered = await registerMainSetForExercise({ date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg', exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 60 })

    await updateHistoricalSession(registered.sessionId, { date: '2026-08-12', dayId: exercise.dayId, notes: 'Buena sesión', routineId: exercise.routineId, status: 'completed' })

    await expect(db.workoutSessions.get(registered.sessionId)).resolves.toMatchObject({ date: '2026-08-12', dayId: exercise.dayId, notes: 'Buena sesión', status: 'completed' })
    await expect(db.exerciseLogs.where('sessionId').equals(registered.sessionId).count()).resolves.toBe(1)
  })

  it('rejects invalid dates when editing a historical session without changing it', async () => {
    const exercise = routineExercise()
    const sessionId = await getOrCreateSessionForDay({ date: '2026-08-10', dayId: exercise.dayId, displayUnit: 'kg', routineId: exercise.routineId })
    await expect(updateHistoricalSession(sessionId, { date: '2026-02-30', dayId: exercise.dayId, routineId: exercise.routineId })).rejects.toThrow()
    expect((await db.workoutSessions.get(sessionId))?.date).toBe('2026-08-10')
  })

  it('rejects an unknown status when editing a historical session', async () => {
    const exercise = routineExercise()
    const sessionId = await getOrCreateSessionForDay({ date: '2026-08-10', dayId: exercise.dayId, displayUnit: 'kg', routineId: exercise.routineId })
    await expect(updateHistoricalSession(sessionId, { date: '2026-08-10', dayId: exercise.dayId, routineId: exercise.routineId, status: 'unknown' as 'draft' })).rejects.toThrow()
    expect((await db.workoutSessions.get(sessionId))?.status).toBe('draft')
  })

  it('allows editing notes of a historical session after its routine and day were deleted', async () => {
    const exercise = routineExercise()
    const sessionId = await getOrCreateSessionForDay({ date: '2026-08-10', dayId: exercise.dayId, displayUnit: 'kg', routineId: exercise.routineId })
    await db.routineDays.delete(exercise.dayId)
    await db.routines.delete(exercise.routineId)
    await updateHistoricalSession(sessionId, { date: '2026-08-10', dayId: exercise.dayId, routineId: exercise.routineId, notes: 'Nota conservada' })
    expect(await db.workoutSessions.get(sessionId)).toMatchObject({ notes: 'Nota conservada', routineName: 'Rutina', dayName: 'Día' })
  })

  it('prevents concurrent edits from moving two sessions onto the same date and day', async () => {
    const exercise = routineExercise()
    const base = { dayId: exercise.dayId, displayUnit: 'kg' as const, routineId: exercise.routineId }
    const first = await getOrCreateSessionForDay({ ...base, date: '2026-08-10' })
    const second = await getOrCreateSessionForDay({ ...base, date: '2026-08-11' })
    const input = { date: '2026-08-12', dayId: exercise.dayId, routineId: exercise.routineId }
    const results = await Promise.allSettled([updateHistoricalSession(first, input), updateHistoricalSession(second, input)])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(await db.workoutSessions.where('[date+dayId]').equals([input.date, input.dayId]).count()).toBe(1)
  })

  it('updates a main set without detaching its drop sets', async () => {
    const exercise = routineExercise()
    await db.routineExercises.put(exercise)
    const registered = await registerMainSetForExercise({ date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg', exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 60 })
    await addDropSet({ displayUnit: 'kg', reps: 6, rir: 2, setLogId: registered.setLogId, weightKg: 40 })

    await updateHistoricalSet({ order: 0, reps: 10, rir: 1, setLogId: registered.setLogId, weightKg: 62.5 })

    await expect(db.setLogs.get(registered.setLogId)).resolves.toMatchObject({ reps: 10, weightKg: 62.5 })
    await expect(db.dropSetLogs.where('setLogId').equals(registered.setLogId).count()).resolves.toBe(1)
  })

  it('rejects an invalid drop set edit without changing its stored values', async () => {
    const exercise = routineExercise()
    const registered = await registerMainSetForExercise({ date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg', exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 60 })
    const dropId = await addDropSet({ displayUnit: 'kg', setLogId: registered.setLogId, reps: 5, rir: 1, weightKg: 40 })
    await expect(updateDropSet(dropId, { reps: 5, rir: -1, weightKg: 40 })).rejects.toThrow()
    expect((await db.dropSetLogs.get(dropId))?.rir).toBe(1)
  })

  it('rejects invalid historical set values without changing the record', async () => {
    const exercise = routineExercise()
    const registered = await registerMainSetForExercise({ date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg', exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 60 })
    await expect(updateHistoricalSet({ setLogId: registered.setLogId, reps: 8, rir: -1, weightKg: 60 })).rejects.toThrow()
    expect((await db.setLogs.get(registered.setLogId))?.rir).toBe(1)
  })

  it('rejects a negative order in a historical set edit', async () => {
    const exercise = routineExercise()
    const registered = await registerMainSetForExercise({ date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg', exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 60 })
    await expect(updateHistoricalSet({ setLogId: registered.setLogId, order: -1, reps: 8, rir: 1, weightKg: 60 })).rejects.toThrow()
    expect((await db.setLogs.get(registered.setLogId))?.order).toBe(0)
  })

  it('rejects an order already used by another set of the same kind', async () => {
    const exercise = routineExercise()
    const first = await registerMainSetForExercise({ date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg', exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 60 })
    const second = await saveMainSet({ exerciseLogId: first.exerciseLogId, displayUnit: 'kg', reps: 8, rir: 1, weightKg: 60 })
    const before = await db.setLogs.get(second.id)
    await expect(updateHistoricalSet({ setLogId: second.id, order: 0, reps: 10, rir: 1, weightKg: 70 })).rejects.toThrow()
    expect(await db.setLogs.get(second.id)).toEqual(before)
  })

  it('rolls back a historical set edit if session state cannot be updated', async () => {
    const exercise = routineExercise({ targetSets: 1 })
    await db.routineExercises.put(exercise)
    const registered = await registerMainSetForExercise({ date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg', exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 60 })
    await db.workoutSessions.update(registered.sessionId, { status: 'draft', manuallyCompleted: false })
    const spy = vi.spyOn(db.workoutSessions, 'update').mockRejectedValueOnce(new Error('falló la actualización'))
    try {
      await expect(updateHistoricalSet({ setLogId: registered.setLogId, reps: 10, rir: 1, weightKg: 70 })).rejects.toThrow()
      expect(await db.setLogs.get(registered.setLogId)).toMatchObject({ reps: 8, weightKg: 60 })
    } finally {
      spy.mockRestore()
    }
  })

  it('keeps all previous set data if a drop edit is invalid', async () => {
    const exercise = routineExercise()
    await db.routineExercises.put(exercise)
    const registered = await registerMainSetForExercise({ date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg', exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 60 })
    await expect(updateSetWithDrops(registered.setLogId, { main: { reps: 9, rir: 1, weightKg: 65 }, deletedDropSetIds: [], drops: [{ id: null, reps: 0, rir: 1, weightKg: 40 }] })).rejects.toThrow()
    expect(await db.setLogs.get(registered.setLogId)).toMatchObject({ reps: 8, weightKg: 60 })
    expect(await db.dropSetLogs.count()).toBe(0)
  })

  it('deletes an exercise and all of its related sets, drops and skips', async () => {
    const exercise = routineExercise()
    await db.routineExercises.put(exercise)
    const registered = await registerMainSetForExercise({ date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg', exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 60 })
    await addDropSet({ displayUnit: 'kg', reps: 6, rir: 2, setLogId: registered.setLogId, weightKg: 40 })

    await deleteHistoricalExercise(registered.exerciseLogId)

    await expect(db.exerciseLogs.get(registered.exerciseLogId)).resolves.toBeUndefined()
    await expect(db.setLogs.where('exerciseLogId').equals(registered.exerciseLogId).count()).resolves.toBe(0)
    await expect(db.dropSetLogs.where('setLogId').equals(registered.setLogId).count()).resolves.toBe(0)
  })

  it('rolls back a historical exercise deletion if updating the session fails', async () => {
    const exercise = routineExercise()
    const registered = await registerMainSetForExercise({ date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg', exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 60 })
    const dropId = await addDropSet({ setLogId: registered.setLogId, weightKg: 30, reps: 5, rir: 1, displayUnit: 'kg' })
    const spy = vi.spyOn(db.workoutSessions, 'update').mockRejectedValueOnce(new Error('falló la actualización'))
    try {
      await expect(deleteHistoricalExercise(registered.exerciseLogId)).rejects.toThrow()
      expect(await db.exerciseLogs.get(registered.exerciseLogId)).toBeDefined()
      expect(await db.setLogs.get(registered.setLogId)).toBeDefined()
      expect(await db.dropSetLogs.get(dropId)).toBeDefined()
    } finally {
      spy.mockRestore()
    }
  })

  it('rolls back deleting a main set and its drops if the session update fails', async () => {
    const exercise = routineExercise()
    const registered = await registerMainSetForExercise({ date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg', exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 60 })
    const dropId = await addDropSet({ setLogId: registered.setLogId, weightKg: 30, reps: 5, rir: 1, displayUnit: 'kg' })
    const spy = vi.spyOn(db.workoutSessions, 'update').mockRejectedValueOnce(new Error('falló la actualización'))
    try {
      await expect(deleteMainSet(registered.setLogId)).rejects.toThrow()
      expect(await db.setLogs.get(registered.setLogId)).toBeDefined()
      expect(await db.dropSetLogs.get(dropId)).toBeDefined()
    } finally {
      spy.mockRestore()
    }
  })

  it('does not leave orphan logs when a set is registered concurrently with session deletion', async () => {
    const exercise = routineExercise()
    const input = { date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg' as const, routineId: exercise.routineId, reps: 8, rir: 1, weightKg: 60 }
    const first = await registerMainSetForExercise({ ...input, exercise })
    const extra = routineExercise({ id: 'extra' })
    const where = db.exerciseLogs.where.bind(db.exerciseLogs)
    let started = false
    let pendingWrite: Promise<unknown> | undefined
    const spy = vi.spyOn(db.exerciseLogs, 'where').mockImplementation(((index: string) => {
      const clause = where(index)
      if (index === 'sessionId' && !started) {
        const equals = clause.equals.bind(clause)
        clause.equals = ((value) => {
          const collection = equals(value)
          const original = collection.toArray.bind(collection)
          collection.toArray = (() => Dexie.Promise.resolve((async () => {
            const logs = await original()
            started = true
            pendingWrite = Dexie.ignoreTransaction(() => registerMainSetForExercise({ ...input, exercise: extra }))
            const race = Promise.race([pendingWrite, new Promise<void>((resolve) => setTimeout(resolve, 40))])
            await (Dexie.currentTransaction ? Dexie.waitFor(race) : race)
            return logs
          })())) as typeof collection.toArray
          return collection
        }) as typeof clause.equals
      }
      return clause
    }) as typeof db.exerciseLogs.where)
    try {
      await deleteWorkoutSession(first.sessionId)
      await pendingWrite
      const sessions = new Set((await db.workoutSessions.toArray()).map((session) => session.id))
      const logs = await db.exerciseLogs.toArray()
      const logIds = new Set(logs.map((log) => log.id))
      expect(logs.every((log) => sessions.has(log.sessionId))).toBe(true)
      expect((await db.setLogs.toArray()).every((set) => logIds.has(set.exerciseLogId))).toBe(true)
    } finally {
      spy.mockRestore()
    }
  })

  it('duplicates only the session structure into a new draft with reference values', async () => {
    const exercise = routineExercise()
    await db.routineExercises.put(exercise)
    const registered = await registerMainSetForExercise({ date: '2026-08-11', dayId: exercise.dayId, displayUnit: 'kg', exercise, reps: 8, rir: 1, routineId: exercise.routineId, weightKg: 60 })

    const duplicate = await duplicateSessionAsDraft({ sourceSessionId: registered.sessionId, targetDate: '2026-08-12' })

    await expect(db.workoutSessions.get(duplicate.sessionId)).resolves.toMatchObject({ date: '2026-08-12', dayId: exercise.dayId, routineId: exercise.routineId, status: 'draft' })
    await expect(db.exerciseLogs.where('sessionId').equals(duplicate.sessionId).count()).resolves.toBe(1)
    await expect(db.setLogs.where('exerciseLogId').anyOf(await db.exerciseLogs.where('sessionId').equals(duplicate.sessionId).primaryKeys()).count()).resolves.toBe(0)
    expect(duplicate.references).toEqual([expect.objectContaining({ reps: 8, weightKg: 60 })])
  })
})

function routineExercise(overrides: Partial<RoutineExercise> = {}): RoutineExercise {
  const now = '2026-08-11T00:00:00.000Z'

  return {
    assetKind: null,
    barWeightKg: 20,
    bundledAssetId: null,
    canonicalName: 'press-inclinado',
    createdAt: now,
    currentWeightKg: 60,
    customAssetId: null,
    dayId: 'day-1',
    equipment: 'Barra',
    id: 'exercise-1',
    loadMode: 'single',
    mainMuscle: 'Pecho',
    name: 'Press inclinado',
    order: 0,
    recommendedRir: 2,
    repsMax: 10,
    repsMin: 8,
    rest: '90 seg',
    restSeconds: 90,
    routineId: 'routine-1',
    sourceExerciseId: 'catalog-1',
    targetSets: 3,
    technicalNotes: '',
    updatedAt: now,
    warmupProtocol: 'none',
    warmupSets: 0,
    ...overrides,
  }
}

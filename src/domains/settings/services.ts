import Papa from 'papaparse'
import type { Table } from 'dexie'
import { CURRENT_SCHEMA_VERSION, dataTables, db } from '../../db/schema'
import type {
  ExerciseCatalogItem,
  ExerciseAsset,
  Routine,
  RoutineDay,
  RoutineExercise,
  WeeklyVolumeTarget,
} from '../routine/types'
import type { AppSettings, DeloadCycle, DeloadOverview, DeloadPhase } from './types'
import type { DropSetLog, ExerciseLog, SetLog, SkipLog, WeightUnit, WorkoutSession } from '../workout/types'
import { normalizeAvailablePlateWeightsKg } from '../../shared/calculations/equipmentLoad'
import { volumeForSet, weeksSince } from '../../shared/calculations/workout'
import { estimatedOneRm } from '../progress/calculations'
import {
  DELOAD_SKIP_COOLDOWN_DAYS,
  addDays,
  daysRemainingInDeload,
  isDeloadComplete,
  isDeloadSuggestionWindow,
  normalizeDeloadSeriesPercent,
  normalizeDeloadWeightPercent,
} from '../../shared/calculations/deload'
import { downloadJson, downloadText } from '../../shared/utils/download'
import { createId } from '../../shared/utils/id'
import { localDateKey } from '../../shared/utils/date'
import { timestampSchema, trainingDateSchema } from '../../shared/validation/dataContract'
import { settingsEntitySchema } from '../../shared/validation/entities'
import { datasetSchema } from '../../shared/validation/dataset'
import { deleteWorkoutSession } from '../workout/services'

/**
 * Exports a full IndexedDB backup JSON file with every persisted Arsen table.
 * Routine and catalog rows keep recipe fields, notes, equipment, and load settings.
 */
export async function exportFullBackup() {
  const data = await db.transaction('r', db.tables, async () => ({
    exportedAt: new Date().toISOString(),
    schemaVersion: CURRENT_SCHEMA_VERSION,
    tables: {
      deloadCycles: await db.deloadCycles.toArray(),
      dropSetLogs: await db.dropSetLogs.toArray(),
      exerciseAssets: await db.exerciseAssets.toArray(),
      exerciseCatalog: await db.exerciseCatalog.toArray(),
      exerciseLogs: await db.exerciseLogs.toArray(),
      routineDays: await db.routineDays.toArray(),
      routineExercises: await db.routineExercises.toArray(),
      routines: await db.routines.toArray(),
      setLogs: await db.setLogs.toArray(),
      settings: (await db.settings.toArray()).map(({ lastContractBackupSha256: _lastBackup, ...settings }) => settings),
      skipLogs: await db.skipLogs.toArray(),
      weeklyVolumeTargets: await db.weeklyVolumeTargets.toArray(),
      workoutSessions: await db.workoutSessions.toArray(),
    },
  }))

  await downloadJson(`arsen-backup-${localDateKey(new Date())}.json`, data)
}

export type BackupImportMode = 'merge' | 'replace'

/**
 * Imports a full backup JSON file, replacing or merging every persisted table after schema validation.
 */
export async function importFullBackup(file: File, mode: BackupImportMode = 'replace') {
  const backup = parseBackup(await file.text(), mode === 'replace')
  const tables = backup.tables
  if (mode === 'replace' && !dataTables().some((table) => (tables[table.name as keyof BackupTables]?.length ?? 0) > 0)) {
    throw new Error('El respaldo no contiene datos para reemplazar los datos locales')
  }

  await db.transaction(
    'rw',
    [
      db.deloadCycles,
      db.dropSetLogs,
      db.exerciseAssets,
      db.exerciseCatalog,
      db.exerciseLogs,
      db.routineDays,
      db.routineExercises,
      db.routines,
      db.setLogs,
      db.settings,
      db.skipLogs,
      db.weeklyVolumeTargets,
      db.workoutSessions,
    ],
    async () => {
      if (mode === 'replace') await clearBackupTables()
      await putBackupTables(tables, mode)
      const rows = await Promise.all(dataTables().map(async (table) => [table.name, await table.toArray()] as const))
      if (!datasetSchema.safeParse(Object.fromEntries(rows)).success) throw new Error('La importación produciría datos o relaciones inválidos')
      if ((await db.settings.get('app'))?.schemaVersion !== CURRENT_SCHEMA_VERSION) throw new Error('La versión de los datos no es compatible')
    },
  )
}

async function clearBackupTables() {
  await Promise.all([
    db.deloadCycles.clear(),
    db.dropSetLogs.clear(),
    db.exerciseAssets.clear(),
    db.exerciseCatalog.clear(),
    db.exerciseLogs.clear(),
    db.routineDays.clear(),
    db.routineExercises.clear(),
    db.routines.clear(),
    db.setLogs.clear(),
    db.settings.clear(),
    db.skipLogs.clear(),
    db.weeklyVolumeTargets.clear(),
    db.workoutSessions.clear(),
  ])
}

async function putBackupTables(tables: BackupTables, mode: BackupImportMode) {
  const shouldImportSettings = mode === 'replace' || !(await db.settings.get('app'))

  await Promise.all([
    putRows(db.deloadCycles, tables.deloadCycles ?? [], mode),
    putRows(db.dropSetLogs, tables.dropSetLogs ?? [], mode),
    putRows(db.exerciseAssets, tables.exerciseAssets ?? [], mode),
    putRows(db.exerciseCatalog, tables.exerciseCatalog ?? [], mode),
    putRows(db.exerciseLogs, tables.exerciseLogs ?? [], mode),
    putRows(db.routineDays, tables.routineDays ?? [], mode),
    putRows(db.routineExercises, tables.routineExercises ?? [], mode),
    putRows(db.routines, (tables.routines ?? []).map((routine) => mode === 'merge' && !shouldImportSettings ? { ...routine, isActive: false } : routine), mode),
    putRows(db.setLogs, tables.setLogs ?? [], mode),
    shouldImportSettings ? putRows(db.settings, tables.settings ?? [], mode) : Promise.resolve(),
    putRows(db.skipLogs, tables.skipLogs ?? [], mode),
    putRows(db.weeklyVolumeTargets, tables.weeklyVolumeTargets ?? [], mode),
    putRows(db.workoutSessions, tables.workoutSessions ?? [], mode),
  ])
}

async function putRows<T extends { id: string }>(table: Table<T, string>, rows: T[], mode: BackupImportMode) {
  if (mode === 'replace') return table.bulkPut(rows)
  const existing = await table.bulkGet(rows.map((row) => row.id))
  return table.bulkPut(rows.filter((_, index) => existing[index] === undefined))
}

export type ProgressExportFilters = {
  canonicalName?: string | null
  dayId?: string | null
}

/**
 * Exports progress JSON: summary, graph points, and chronological main-set timeline.
 */
export async function exportProgressJson(filters: ProgressExportFilters = {}) {
  const data = await buildProgressExport(filters)
  await downloadJson(progressExportFilename(filters, 'json'), data)
}

/**
 * Exports progress CSV for end users, with one row per main set and drop set.
 */
export async function exportProgressCsv(filters: ProgressExportFilters = {}) {
  const data = await buildProgressExport(filters)
  const rows = [CSV_EXPORT_HEADERS, ...data.timeline.flatMap(csvRowsForTimelineRow)]
  const csv = `\ufeffsep=;
${Papa.unparse(rows, { delimiter: ';' })}`

  await downloadText(progressExportFilename(filters, 'csv'), csv, 'text/csv;charset=utf-8')
}

export async function buildSessionExport(sessionId: string) {
  const session = await db.workoutSessions.get(sessionId)
  if (!session) throw new Error('SesiÃ³n no encontrada')
  const progress = await buildProgressExport()
  const timeline = progress.timeline.filter((row) => row.sessionId === sessionId)
  return {
    exportedAt: new Date().toISOString(),
    filters: { scope: 'session' as const, sessionId },
    schemaVersion: CURRENT_SCHEMA_VERSION,
    session,
    summary: {
      exercises: new Set(timeline.map((row) => row.canonicalName)).size,
      sessions: 1,
      sets: timeline.length,
      volume: timeline.reduce((total, row) => total + row.volume, 0),
    },
    timeline,
  }
}

export async function exportSessionJson(sessionId: string) {
  const data = await buildSessionExport(sessionId)
  await downloadJson(`arsen-sesion-${data.session.date}.json`, data)
}

export async function exportSessionCsv(sessionId: string) {
  const data = await buildSessionExport(sessionId)
  const rows = [CSV_EXPORT_HEADERS, ...data.timeline.flatMap(csvRowsForTimelineRow)]
  const csv = `\ufeffsep=;\n${Papa.unparse(rows, { delimiter: ';' })}`
  await downloadText(`arsen-sesion-${data.session.date}.csv`, csv, 'text/csv;charset=utf-8')
}

const OPEN_DELOAD_STATUSES = ['suggested', 'scheduled', 'active'] as const

function isOpenDeloadStatus(status: DeloadCycle['status']) {
  return OPEN_DELOAD_STATUSES.some((candidate) => candidate === status)
}

export function getDeloadInputs() {
  return Promise.all([
    db.settings.get('app'),
    db.workoutSessions.orderBy('date').first(),
    db.deloadCycles.toArray(),
  ])
}

export async function getDeloadOverview(currentDate = localDateKey(new Date())): Promise<DeloadOverview> {
  assertDeloadDate(currentDate)
  return db.transaction('rw', [db.settings, db.workoutSessions, db.deloadCycles], async () => {
    await applyDeloadDateTransitions(currentDate)

    const [settings, firstSession, cycles] = await Promise.all([
      db.settings.get('app'),
      db.workoutSessions.orderBy('date').first(),
      db.deloadCycles.toArray(),
    ])
    const sortedCycles = [...cycles].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    const currentCycle = sortedCycles.find((cycle) => isOpenDeloadStatus(cycle.status)) ?? null
    const lastCompleted = cycles
      .filter((cycle) => cycle.status === 'completed' && cycle.completedAt)
      .sort((a, b) => b.completedAt!.localeCompare(a.completedAt!))[0] ?? null
    const lastSkipped = cycles
      .filter((cycle) => cycle.status === 'skipped' && cycle.skippedAt)
      .sort((a, b) => b.skippedAt!.localeCompare(a.skippedAt!))[0] ?? null
    const cooldownUntil = lastSkipped?.skippedAt ? addDays(lastSkipped.skippedAt, DELOAD_SKIP_COOLDOWN_DAYS) : null
    const cooldownActive = Boolean(cooldownUntil && currentDate < cooldownUntil)
    const firstLogDate = firstSession?.date ?? null
    const lastCompletedDate = lastCompleted?.completedAt ?? null
    const anchorDate = lastCompletedDate ?? firstLogDate
    const weeksSinceAnchor = anchorDate ? weeksSince(anchorDate, currentDate) : 0
    const seriesReductionPercent = normalizeDeloadSeriesPercent(settings?.deloadSeriesReductionPercent)
    const weightReductionPercent = normalizeDeloadWeightPercent(settings?.deloadWeightReductionPercent)

    if (currentCycle) {
      const phase: DeloadPhase = currentCycle.status === 'active' ? 'active' : currentCycle.status === 'scheduled' ? 'scheduled' : 'suggested'

      return {
        anchorDate,
        cooldownUntil: cooldownActive ? cooldownUntil : null,
        currentCycle,
        daysRemaining:
          currentCycle.status === 'active' && currentCycle.startedAt
            ? daysRemainingInDeload(currentCycle.startedAt, currentDate)
            : null,
        firstLogDate,
        lastCompletedDate,
        phase,
        seriesReductionPercent,
        shouldNotify: currentCycle.status === 'suggested',
        weeksSinceAnchor,
        weightReductionPercent,
      }
    }

    const justCompleted = sortedCycles.find((cycle) => cycle.status === 'completed' && cycle.completedAt === currentDate) ?? null
    if (justCompleted) {
      return {
        anchorDate: justCompleted.completedAt,
        cooldownUntil: null,
        currentCycle: justCompleted,
        daysRemaining: null,
        firstLogDate,
        lastCompletedDate: justCompleted.completedAt,
        phase: 'completed',
        seriesReductionPercent,
        shouldNotify: false,
        weeksSinceAnchor: 0,
        weightReductionPercent,
      }
    }

    if (!cooldownActive && isDeloadSuggestionWindow(anchorDate, currentDate)) {
      const suggested = await createSuggestedDeload(currentDate)

      return {
        anchorDate,
        cooldownUntil: null,
        currentCycle: suggested,
        daysRemaining: null,
        firstLogDate,
        lastCompletedDate,
        phase: 'suggested',
        seriesReductionPercent,
        shouldNotify: true,
        weeksSinceAnchor,
        weightReductionPercent,
      }
    }

    return {
      anchorDate,
      cooldownUntil: cooldownActive ? cooldownUntil : null,
      currentCycle: null,
      daysRemaining: null,
      firstLogDate,
      lastCompletedDate,
      phase: 'idle',
      seriesReductionPercent,
      shouldNotify: false,
      weeksSinceAnchor,
      weightReductionPercent,
    }
  })
}

export async function scheduleDeload(startDate: string, currentDate = localDateKey(new Date())) {
  assertDeloadDate(startDate)
  assertDeloadDate(currentDate)
  if (!startDate || startDate <= currentDate) throw new Error('Programa una fecha futura')
  const now = new Date().toISOString()

  await db.transaction('rw', db.deloadCycles, async () => {
    await closeOpenDeloadCycles(now, currentDate)
    await db.deloadCycles.add({
      completedAt: null,
      createdAt: now,
      id: createId('deload'),
      scheduledStartDate: startDate,
      skippedAt: null,
      startedAt: null,
      status: 'scheduled',
      suggestedAt: null,
      updatedAt: now,
    })
  })
}

export async function startDeloadNow(currentDate = localDateKey(new Date())) {
  assertDeloadDate(currentDate)
  const now = new Date().toISOString()

  await db.transaction('rw', db.deloadCycles, async () => {
    await closeOpenDeloadCycles(now, currentDate)
    await db.deloadCycles.add({
      completedAt: null,
      createdAt: now,
      id: createId('deload'),
      scheduledStartDate: null,
      skippedAt: null,
      startedAt: currentDate,
      status: 'active',
      suggestedAt: null,
      updatedAt: now,
    })
  })
}

export async function skipDeloadSuggestion(currentDate = localDateKey(new Date())) {
  assertDeloadDate(currentDate)
  await db.transaction('rw', db.deloadCycles, async () => {
    const open = await getOpenDeloadCycle()
    if (!open || open.status !== 'suggested') return
    if (open.suggestedAt && currentDate < open.suggestedAt) throw new Error('La fecha no puede ser anterior a la sugerencia')
    await db.deloadCycles.update(open.id, {
      skippedAt: currentDate,
      status: 'skipped',
      updatedAt: new Date().toISOString(),
    })
  })
}

export async function completeActiveDeload(currentDate = localDateKey(new Date())) {
  assertDeloadDate(currentDate)
  await db.transaction('rw', db.deloadCycles, async () => {
    const open = await getOpenDeloadCycle()
    if (!open || open.status !== 'active') return
    if (!open.startedAt || currentDate < open.startedAt) throw new Error('La fecha no puede ser anterior al inicio de la descarga')
    await db.deloadCycles.update(open.id, {
      completedAt: currentDate,
      status: 'completed',
      updatedAt: new Date().toISOString(),
    })
  })
}

function assertDeloadDate(date: string) {
  if (!trainingDateSchema.safeParse(date).success) throw new Error('La fecha de descarga no es válida')
}

export async function updateDeloadReductionSettings(input: {
  seriesReductionPercent: number
  weightReductionPercent: number
}) {
  if (!settingsEntitySchema.shape.deloadSeriesReductionPercent.unwrap().safeParse(input.seriesReductionPercent).success || !settingsEntitySchema.shape.deloadWeightReductionPercent.unwrap().safeParse(input.weightReductionPercent).success) throw new Error('Los porcentajes de descarga están fuera del rango permitido')
  await db.settings.update('app', {
    deloadSeriesReductionPercent: input.seriesReductionPercent,
    deloadWeightReductionPercent: input.weightReductionPercent,
    updatedAt: new Date().toISOString(),
  })
}

async function applyDeloadDateTransitions(currentDate: string) {
  const open = await getOpenDeloadCycle()
  if (!open) return

  const now = new Date().toISOString()
  if (open.status === 'scheduled' && open.scheduledStartDate && open.scheduledStartDate <= currentDate) {
    await db.deloadCycles.update(open.id, {
      startedAt: open.scheduledStartDate,
      status: 'active',
      updatedAt: now,
    })
    return
  }

  if (open.status === 'active' && open.startedAt && isDeloadComplete(open.startedAt, currentDate)) {
    await db.deloadCycles.update(open.id, {
      completedAt: currentDate,
      status: 'completed',
      updatedAt: now,
    })
  }
}

async function getOpenDeloadCycle() {
  const cycles = await db.deloadCycles.toArray()

  return cycles
    .filter((cycle) => isOpenDeloadStatus(cycle.status))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null
}

async function createSuggestedDeload(currentDate: string) {
  const existing = await getOpenDeloadCycle()
  if (existing) return existing

  const now = new Date().toISOString()
  const cycle: DeloadCycle = {
    completedAt: null,
    createdAt: now,
    id: createId('deload'),
    scheduledStartDate: null,
    skippedAt: null,
    startedAt: null,
    status: 'suggested',
    suggestedAt: currentDate,
    updatedAt: now,
  }
  await db.deloadCycles.add(cycle)

  return cycle
}

async function closeOpenDeloadCycles(now: string, currentDate: string) {
  const openCycles = (await db.deloadCycles.toArray()).filter((cycle) => isOpenDeloadStatus(cycle.status))
  if (openCycles.some((cycle) => (cycle.startedAt && cycle.startedAt > currentDate) || (cycle.suggestedAt && cycle.suggestedAt > currentDate))) throw new Error('La fecha no puede ser anterior al ciclo activo')

  await Promise.all(
    openCycles.map((cycle) =>
      db.deloadCycles.update(cycle.id, {
        skippedAt: currentDate,
        status: 'skipped',
        updatedAt: now,
      }),
    ),
  )
}

export async function getStorageOverview() {
  const [routines, sessions, exerciseLogs, setLogs, estimate, persisted] = await Promise.all([
    db.routines.count(),
    db.workoutSessions.count(),
    db.exerciseLogs.count(),
    db.setLogs.count(),
    navigator.storage?.estimate?.() ?? Promise.resolve({ quota: undefined, usage: undefined }),
    navigator.storage?.persisted?.() ?? Promise.resolve(null),
  ])

  return {
    exerciseLogs,
    persisted,
    quota: estimate.quota ?? null,
    routines,
    sessions,
    setLogs,
    usage: estimate.usage ?? null,
  }
}

export async function requestPersistentStorage() {
  if (!navigator.storage?.persist) return false

  return navigator.storage.persist()
}

export async function getAppSettings() {
  return db.settings.get('app')
}

export async function updatePreferredUnit(preferredUnit: WeightUnit) {
  if (!settingsEntitySchema.shape.preferredUnit.safeParse(preferredUnit).success) throw new Error('La unidad de peso no es válida')
  await db.settings.update('app', {
    preferredUnit,
    updatedAt: new Date().toISOString(),
  })
}

export function resolveAvailablePlateWeightsKg(settings?: Pick<AppSettings, 'availablePlateWeightsKg'> | null) {
  return normalizeAvailablePlateWeightsKg(settings?.availablePlateWeightsKg)
}

export async function updateAvailablePlateWeights(availablePlateWeightsKg: number[]) {
  if (!Array.isArray(availablePlateWeightsKg) || availablePlateWeightsKg.some((weight) => !Number.isFinite(weight) || !Number.isFinite(weight * 100) || Math.round(weight * 100) <= 0)) throw new Error('Los pesos de discos deben ser números positivos')
  await db.settings.update('app', {
    availablePlateWeightsKg: normalizeAvailablePlateWeightsKg(availablePlateWeightsKg),
    updatedAt: new Date().toISOString(),
  })
}

export async function deleteAllWorkoutLogs() {
  await deleteSessionsInTransaction(async () => (await db.workoutSessions.toArray()).map((session) => session.id))
}

export async function deleteActiveRoutineWorkoutLogs() {
  await deleteSessionsInTransaction(async () => {
    const settings = await db.settings.get('app')
    if (!settings?.activeRoutineId) return []
    return (await db.workoutSessions.where('routineId').equals(settings.activeRoutineId).toArray()).map((session) => session.id)
  })
}

export async function deleteWorkoutLogsByDateRange(startDate: string, endDate: string) {
  if (!trainingDateSchema.safeParse(startDate).success || !trainingDateSchema.safeParse(endDate).success) throw new Error('Selecciona fechas válidas')
  if (startDate > endDate) throw new Error('La fecha inicial no puede ser mayor a la final')

  await deleteSessionsInTransaction(async () => (await db.workoutSessions.where('date').between(startDate, endDate, true, true).toArray()).map((session) => session.id))
}

async function deleteSessionsInTransaction(getIds: () => Promise<string[]>) {
  await db.transaction('rw', [db.settings, db.workoutSessions, db.exerciseLogs, db.setLogs, db.dropSetLogs, db.skipLogs], async () => {
    for (const id of await getIds()) await deleteWorkoutSession(id)
  })
}

export async function buildProgressExport(filters: ProgressExportFilters = {}) {
  const [routines, days, exercises, sessions, exerciseLogs, setLogs, dropSetLogs] = await db.transaction('r', [db.routines, db.routineDays, db.routineExercises, db.workoutSessions, db.exerciseLogs, db.setLogs, db.dropSetLogs], () => Promise.all([
    db.routines.toArray(),
    db.routineDays.toArray(),
    db.routineExercises.toArray(),
    db.workoutSessions.orderBy('date').toArray(),
    db.exerciseLogs.toArray(),
    db.setLogs.toArray(),
    db.dropSetLogs.toArray(),
  ]))
  const routineById = new Map(routines.map((routine) => [routine.id, routine]))
  const dayById = new Map(days.map((day) => [day.id, day]))
  const exerciseById = new Map(exercises.map((exercise) => [exercise.id, exercise]))
  const visibleSessions = filters.dayId ? sessions.filter((session) => session.dayId === filters.dayId) : sessions
  const sessionById = new Map(visibleSessions.map((session) => [session.id, session]))
  const exerciseLogById = new Map(exerciseLogs.map((log) => [log.id, log]))
  const dropSetsBySetId = new Map<string, typeof dropSetLogs>()

  for (const dropSet of dropSetLogs) {
    const current = dropSetsBySetId.get(dropSet.setLogId)
    if (current) {
      current.push(dropSet)
    } else {
      dropSetsBySetId.set(dropSet.setLogId, [dropSet])
    }
  }

  const timeline = setLogs
    .filter((set) => set.kind === 'main')
    .flatMap((set) => {
      const log = exerciseLogById.get(set.exerciseLogId)
      const session = log ? sessionById.get(log.sessionId) : undefined
      if (!log || !session) return []
      if (filters.canonicalName && log.snapshot.canonicalName !== filters.canonicalName) return []

      const routine = routineById.get(session.routineId)
      const day = dayById.get(session.dayId)
      const exercise = exerciseById.get(log.routineExerciseId)
      const dropSets = dropSetsBySetId.get(set.id) ?? []

      return [
        {
          canonicalName: log.snapshot.canonicalName,
          date: session.date,
          dayId: session.dayId,
          dayName: session.dayName ?? day?.name ?? 'Dia eliminado',
          dropSets,
          equipment: log.snapshot.equipment,
          exerciseLogId: log.id,
          exerciseName: log.snapshot.name,
          mainMuscle: log.snapshot.mainMuscle,
          reps: set.reps,
          rir: set.rir,
          routineExerciseId: log.routineExerciseId,
          routineId: session.routineId,
          routineName: session.routineName ?? routine?.name ?? 'Rutina eliminada',
          sessionId: session.id,
          setOrder: set.order + 1,
          setLogId: set.id,
          estimatedOneRmKg: estimatedOneRm(set)?.valueKg ?? null,
          oneRmKind: estimatedOneRm(set)?.kind ?? null,
          sourceExerciseId: exercise?.id ?? log.routineExerciseId,
          volume: volumeForSet(set) + dropSets.reduce((total, dropSet) => total + volumeForSet(dropSet), 0),
          weightKg: set.weightKg,
        },
      ]
    })
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        a.routineName.localeCompare(b.routineName) ||
        a.exerciseName.localeCompare(b.exerciseName) ||
        a.setOrder - b.setOrder,
    )
  const graphPoints = buildGraphPoints(timeline)
  const timelineSessionIds = new Set(timeline.map((row) => row.sessionId))
  const timelineRoutineIds = new Set(timeline.map((row) => row.routineId))
  const isFiltered = Boolean(filters.dayId || filters.canonicalName)

  return {
    exportedAt: new Date().toISOString(),
    filters: {
      canonicalName: filters.canonicalName ?? null,
      dayId: filters.dayId ?? null,
      scope: isFiltered ? 'filtered' : 'all',
    },
    schemaVersion: CURRENT_SCHEMA_VERSION,
    graphPoints,
    summary: {
      exercises: new Set(timeline.map((row) => row.canonicalName)).size,
      routines: isFiltered ? timelineRoutineIds.size : routines.length,
      sessions: filters.canonicalName ? timelineSessionIds.size : visibleSessions.length,
      sets: timeline.length,
      volume: timeline.reduce((total, row) => total + row.volume, 0),
    },
    timeline,
  }
}

function buildGraphPoints(timeline: Array<{ canonicalName: string; date: string; exerciseName: string; routineId: string; routineName: string; estimatedOneRmKg: number | null; sessionId: string; volume: number }>) {
  const points = new Map<
    string,
    {
      canonicalName: string
      date: string
      exerciseName: string
      routineId: string
      routineName: string
      estimatedOneRmKg: number | null
      sessionId: string
      volume: number
    }
  >()

  for (const row of timeline) {
    const key = `${row.sessionId}:${row.canonicalName}`
    const current = points.get(key)

    points.set(key, {
      canonicalName: row.canonicalName,
      date: row.date,
      exerciseName: row.exerciseName,
      routineId: row.routineId,
      routineName: row.routineName,
      estimatedOneRmKg: current?.estimatedOneRmKg === null || current?.estimatedOneRmKg === undefined
        ? row.estimatedOneRmKg
        : row.estimatedOneRmKg === null
          ? current.estimatedOneRmKg
          : Math.max(current.estimatedOneRmKg, row.estimatedOneRmKg),
      sessionId: row.sessionId,
      volume: (current?.volume ?? 0) + row.volume,
    })
  }

  return [...points.values()].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      a.routineName.localeCompare(b.routineName) ||
      a.exerciseName.localeCompare(b.exerciseName),
  )
}

const CSV_EXPORT_HEADERS = [
  'Fecha',
  'Rutina',
  'Dia',
  'Ejercicio',
  'Musculo',
  'Equipo',
  'Serie',
  'Tipo de serie',
  'Serie principal',
  'Peso (kg)',
  'Repeticiones',
  'RIR',
  'Volumen',
  '1RM estimada (kg)',
  'Tipo de 1RM',
]

type ProgressTimelineRow = Awaited<ReturnType<typeof buildProgressExport>>['timeline'][number]

function csvRowsForTimelineRow(row: ProgressTimelineRow) {
  const mainRow = csvRow({
    dayName: row.dayName,
    equipment: row.equipment,
    exerciseName: row.exerciseName,
    mainMuscle: row.mainMuscle,
    parentSetOrder: '',
    reps: row.reps,
    rir: row.rir,
    routineName: row.routineName,
    estimatedOneRmKg: row.estimatedOneRmKg,
    oneRmKind: row.oneRmKind,
    setOrder: row.setOrder,
    setType: 'principal',
    trainedAt: row.date,
    volume: volumeForSet(row),
    weightKg: row.weightKg,
  })
  const dropRows = [...row.dropSets]
    .sort((a, b) => a.order - b.order)
    .map((dropSet) =>
      csvRow({
        dayName: row.dayName,
        equipment: row.equipment,
        exerciseName: row.exerciseName,
        mainMuscle: row.mainMuscle,
        parentSetOrder: row.setOrder,
        reps: dropSet.reps,
        rir: dropSet.rir,
        routineName: row.routineName,
        estimatedOneRmKg: null,
        oneRmKind: null,
        setOrder: `Drop ${dropSet.order + 1}`,
        setType: 'drop',
        trainedAt: row.date,
        volume: volumeForSet(dropSet),
        weightKg: dropSet.weightKg,
      }),
    )

  return [mainRow, ...dropRows]
}

function csvRow(input: {
  dayName: string
  equipment: string
  exerciseName: string
  mainMuscle: string
  parentSetOrder: number | ''
  reps: number
  rir: number
  routineName: string
  estimatedOneRmKg: number | null
  oneRmKind: 'direct' | 'estimated' | null
  setOrder: number | string
  setType: 'principal' | 'drop'
  trainedAt: string
  volume: number
  weightKg: number
}) {
  return [
    input.trainedAt,
    formatCsvText(input.routineName),
    formatCsvText(input.dayName),
    formatCsvText(input.exerciseName),
    formatCsvText(input.mainMuscle),
    formatCsvText(input.equipment),
    String(input.setOrder),
    input.setType,
    String(input.parentSetOrder),
    formatCsvDecimal(input.weightKg),
    String(input.reps),
    String(input.rir),
    formatCsvDecimal(input.volume),
    input.estimatedOneRmKg === null ? '' : formatCsvDecimal(input.estimatedOneRmKg),
    input.oneRmKind === 'estimated' ? 'estimada' : input.oneRmKind === 'direct' ? 'directa' : '',
  ]
}

function formatCsvText(value: string) {
  return value.replace(/[\r\n]+/g, ' ').trim()
}

function formatCsvDecimal(value: number) {
  return value.toFixed(2).replace('.', ',')
}


function progressExportFilename(filters: ProgressExportFilters, extension: 'csv' | 'json') {
  const suffix = filters.dayId || filters.canonicalName ? '-filtrado' : ''

  return `arsen-progreso${suffix}-${localDateKey(new Date())}.${extension}`
}

type BackupTables = {
  deloadCycles?: DeloadCycle[]
  dropSetLogs?: DropSetLog[]
  exerciseAssets?: ExerciseAsset[]
  exerciseCatalog?: ExerciseCatalogItem[]
  exerciseLogs?: ExerciseLog[]
  routineDays?: RoutineDay[]
  routineExercises?: RoutineExercise[]
  routines?: Routine[]
  setLogs?: SetLog[]
  settings?: AppSettings[]
  skipLogs?: SkipLog[]
  weeklyVolumeTargets?: WeeklyVolumeTarget[]
  workoutSessions?: WorkoutSession[]
}

function parseBackup(content: string, requireComplete: boolean): { tables: BackupTables } {
  const parsed: unknown = JSON.parse(content)
  if (typeof parsed !== 'object' || parsed === null || !('schemaVersion' in parsed) || parsed.schemaVersion !== CURRENT_SCHEMA_VERSION || !('exportedAt' in parsed) || !timestampSchema.safeParse(parsed.exportedAt).success) {
    throw new Error('La versión o fecha del respaldo no es válida')
  }
  const rawTables = typeof parsed === 'object' && parsed !== null && 'tables' in parsed ? parsed.tables : null
  if (typeof rawTables !== 'object' || rawTables === null || !dataTables().some((table) => Object.hasOwn(rawTables, table.name))) {
    throw new Error('El archivo no es un respaldo Arsen valido')
  }
  if ('settings' in rawTables && Array.isArray(rawTables.settings) && rawTables.settings.some((setting: unknown) => typeof setting === 'object' && setting !== null && 'lastContractBackupSha256' in setting)) {
    throw new Error('El respaldo contiene datos locales incompatibles')
  }
  if (requireComplete && dataTables().some((table) => !Object.hasOwn(rawTables, table.name) || !Array.isArray((rawTables as Record<string, unknown>)[table.name]))) {
    throw new Error('El respaldo está incompleto y no puede reemplazar los datos locales')
  }
  if (requireComplete) {
    const strict = datasetSchema.safeParse(rawTables)
    if (!strict.success) throw new Error('El respaldo contiene datos o relaciones inválidos')
    return { tables: strict.data }
  }
  const result = datasetSchema.innerType().partial().strict().safeParse(rawTables)
  if (!result.success) {
    throw new Error('El archivo no es un respaldo Arsen valido')
  }
  for (const table of dataTables()) {
    const rows = result.data[table.name as keyof BackupTables] ?? []
    if (new Set(rows.map((row) => row.id)).size !== rows.length) throw new Error('El respaldo contiene identificadores duplicados')
  }

  return { tables: result.data as BackupTables }
}

// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import type { WeightIncreaseRecommendation } from '../../../shared/calculations/progression'
import { WorkoutPage } from './WorkoutPage'
import type { RoutineDay, RoutineExercise } from '../../routine/types'
import type { DropSetLog, ExerciseLog, LastSessionReference, SetLog, WorkoutSession } from '../types'
import { confirmDanger } from '../../../shared/utils/alerts'
import { applyLastCompletedSessionToRoutine, completeSessionForDay, deleteMainSet, registerWarmupForExercise, skipRoutineExerciseForDay, updateSessionExercisePlan, updateSetWithDrops } from '../services'
import { setActiveRoutine } from '../../routine/services'
import type { DeloadOverview } from '../../settings/types'

vi.mock('dexie-react-hooks', () => ({
  useLiveQuery: (callback: () => unknown) => callback(),
}))

const workoutMocks = vi.hoisted(() => ({
  completeActiveDeload: vi.fn(() => Promise.resolve()),
  noRoutine: false,
  healthEnabled: false,
  setLogs: [] as SetLog[],
  dropSets: [] as DropSetLog[],
  sessionStatus: 'draft' as WorkoutSession['status'],
  hasSession: true,
  exerciseSkipped: false,
  allDone: false,
  sessionExercises: null as RoutineExercise[] | null,
  pendingSessions: [] as WorkoutSession[],
  rotationStatus: {
    daysWithoutTraining: 0,
    missedScheduledDay: false,
    nextDay: null as RoutineDay | null,
    sessionsWithMainSets: [],
    shouldShow: false,
  },
  receivedProgressionGoals: [] as Array<Pick<RoutineExercise, 'id' | 'recommendedRir' | 'repsMax' | 'repsMin' | 'targetSets'>>,
  weightIncreaseRecommendations: [] as WeightIncreaseRecommendation[],
  lastSessionReferences: new Map<string, LastSessionReference>(),
  deloadOverview: {
    anchorDate: '2026-07-01',
    cooldownUntil: null,
    currentCycle: null,
    daysRemaining: null,
    firstLogDate: '2026-07-01',
    lastCompletedDate: null,
    phase: 'idle',
    seriesReductionPercent: 50,
    shouldNotify: false,
    weeksSinceAnchor: 2,
    weightReductionPercent: 80,
  } as DeloadOverview,
}))

vi.mock('../../routine/hooks', () => ({
  useActiveRoutineBundle: () => workoutMocks.noRoutine ? null : ({
    days: [day, day2],
    exercisesByDay: new Map([
      [day.id, [exercise, otherExercise]],
      [day2.id, [day2Exercise]],
    ]),
    routine,
    settings: {
      availablePlateWeightsKg: [20, 10],
      preferredUnit: 'kg',
    },
  }),
  useExerciseAssets: () => [],
  useExerciseCatalog: () => [{ ...exercise, id: 'catalog-extra', name: 'Remo adicional', defaultTargetSets: 3, defaultRepsMin: 8, defaultRepsMax: 10, defaultRecommendedRir: 2, defaultRestSeconds: 90 }],
  useRoutines: () => [routine, routine2],
  useWorkoutDayById: (dayId: string | null) => {
    if (workoutMocks.noRoutine) return null
    const selectedDay = dayId === day2.id ? day2 : day
    return {
      day: selectedDay,
      dayExercises: selectedDay.id === day2.id ? [day2Exercise] : [exercise, otherExercise],
      routine: {
        id: 'routine-1',
        name: 'Mi rutina actual',
      },
      settings: {
        availablePlateWeightsKg: [20, 10],
        preferredUnit: 'kg',
      },
    }
  },
}))

vi.mock('../hooks', () => ({
  useDeloadOverview: () => workoutMocks.deloadOverview,
  usePendingWorkoutSessions: () => workoutMocks.pendingSessions,
  useWeightIncreaseRecommendations: (exercises: RoutineExercise[]) => {
    workoutMocks.receivedProgressionGoals = exercises.map(({ id, recommendedRir, repsMax, repsMin, targetSets }) => ({ id, recommendedRir, repsMax, repsMin, targetSets }))
    return exercises.some((item) => item.id === 'exercise-1' && item.targetSets === 4 && item.repsMax === 10 && item.recommendedRir === 2)
      ? workoutMocks.weightIncreaseRecommendations.filter((recommendation) => exercises.some((item) => item.id === recommendation.exerciseId))
      : workoutMocks.weightIncreaseRecommendations
  },
  useWorkoutRotationStatus: () => workoutMocks.rotationStatus,
  useLastSessionReferencesForDay: () => workoutMocks.lastSessionReferences,
  useWorkoutProgress: () => ({
    completedCount: workoutMocks.allDone ? 2 : 0,
    dropSets: workoutMocks.dropSets,
    exerciseLogByExerciseId: new Map([
      [exercise.id, exerciseLog],
      [otherExercise.id, otherExerciseLog],
    ]),
    inProgressCount: 1,
    pendingCount: 0,
    progress: {
      session: workoutMocks.hasSession ? {
        id: 'session-1',
        notes: 'Sesion inicial',
        status: workoutMocks.sessionStatus,
        sessionExercises: workoutMocks.sessionExercises ?? undefined,
      } : null,
    },
    setLogs: workoutMocks.setLogs,
    setsByExerciseLogId: new Map([
      [exerciseLog.id, 1],
      [otherExerciseLog.id, 1],
    ]),
    skippedCount: 0,
    stateByExerciseId: new Map([[exercise.id, workoutMocks.exerciseSkipped ? 'skipped' : 'in_progress']]),
  }),
}))

vi.mock('../services', () => ({
  addDropSet: vi.fn(() => Promise.resolve()),
  applyLastCompletedSessionToRoutine: vi.fn(() => Promise.resolve()),
  completeSessionForDay: vi.fn(() => Promise.resolve('session-1')),
  deleteDropSet: vi.fn(() => Promise.resolve()),
  deleteMainSet: vi.fn(() => Promise.resolve()),
  skipRoutineExerciseForDay: vi.fn(() => Promise.resolve('session-1')),
  reactivateExercise: vi.fn(() => Promise.resolve()),
  registerWarmupForExercise: vi.fn(() => Promise.resolve({ exerciseLogId: 'log-1', sessionId: 'session-1', setLogId: 'warmup-1' })),
  updateExerciseNotesForDay: vi.fn(() => Promise.resolve('log-1')),
  updateSessionNotesForDay: vi.fn(() => Promise.resolve('session-1')),
  updateSessionExercisePlan: vi.fn(() => Promise.resolve('session-1')),
  updateDropSet: vi.fn(() => Promise.resolve()),
  updateMainSet: vi.fn(() => Promise.resolve()),
  updateSetWithDrops: vi.fn(() => Promise.resolve()),
}))

vi.mock('../../routine/services', () => ({
  setActiveRoutine: vi.fn(() => Promise.resolve()),
}))

vi.mock('../../settings/services', () => ({
  completeActiveDeload: vi.fn(() => Promise.resolve()),
  getAppSettings: vi.fn(() => ({ healthIntegrationEnabled: workoutMocks.healthEnabled })),
}))
vi.mock('../../settings/notificationCenter', () => ({ getNotices: vi.fn(async () => []), dismissNotice: vi.fn(async () => {}), syncNotices: vi.fn(async () => {}) }))

vi.mock('../../health/services', () => ({
  syncAllWorkoutHealth: vi.fn(() => Promise.resolve({ syncedSessions: 0 })),
}))

vi.mock('../../../shared/utils/alerts', () => ({
  confirmDanger: vi.fn(() => Promise.resolve(true)),
}))

describe('WorkoutPage', () => {
  it('guides a new user to create a routine instead of showing a perpetual loading state', () => {
    workoutMocks.noRoutine = true
    render(<MemoryRouter><WorkoutPage /></MemoryRouter>)
    expect(screen.getByRole('link', { name: 'Crear mi rutina' })).toHaveAttribute('href', '/rutina')
    expect(screen.queryByText('Cargando rutina')).not.toBeInTheDocument()
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    window.localStorage.clear()
  })

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2026-07-20T12:00:00'))
    vi.clearAllMocks()
    workoutMocks.noRoutine = false
    workoutMocks.setLogs = [setLog, otherSetLog]
    workoutMocks.dropSets = []
    workoutMocks.healthEnabled = false
    workoutMocks.sessionStatus = 'draft'
    workoutMocks.hasSession = true
    workoutMocks.exerciseSkipped = false
    workoutMocks.allDone = false
    workoutMocks.sessionExercises = null
    workoutMocks.pendingSessions = []
    workoutMocks.rotationStatus = {
      daysWithoutTraining: 0,
      missedScheduledDay: false,
      nextDay: null,
      sessionsWithMainSets: [],
      shouldShow: false,
    }
    workoutMocks.receivedProgressionGoals = []
    workoutMocks.weightIncreaseRecommendations = []
    workoutMocks.lastSessionReferences = new Map()
    workoutMocks.deloadOverview = {
      anchorDate: '2026-07-01',
      cooldownUntil: null,
      currentCycle: null,
      daysRemaining: null,
      firstLogDate: '2026-07-01',
      lastCompletedDate: null,
      phase: 'idle',
      seriesReductionPercent: 50,
      shouldNotify: false,
      weeksSinceAnchor: 2,
      weightReductionPercent: 80,
    } as DeloadOverview
    exercise.equipment = 'Barra'
    exercise.loadMode = 'split'
    exercise.barWeightKg = 20
    exercise.currentWeightKg = 60
    exercise.targetSets = 4
    exercise.repsMin = 8
    exercise.repsMax = 10
    exercise.warmupProtocol = 'none'
  })

  it('renders clean daily workout with current exercise rest visible', () => {
    render(<WorkoutPage />)

    expect(screen.getByRole('heading', { name: /Entreno/i })).toBeInTheDocument()
    expect(screen.getByText('Mi rutina actual - Dia 1')).toBeInTheDocument()
    expect(screen.getAllByText('Press inclinado').length).toBeGreaterThan(0)
    expect(screen.queryByLabelText('Notas personales')).not.toBeInTheDocument()
    expect(screen.queryByText('Fecha de sesion')).not.toBeInTheDocument()
    expect(screen.getByText('Descanso')).toBeInTheDocument()
    expect(screen.getByText('1:30 min')).toBeInTheDocument()
    expect(screen.getByLabelText('Descanso recomendado')).toHaveTextContent('Descanso1:30 min')
  })

  it('distinguishes a completed session from an active one', () => {
    workoutMocks.sessionStatus = 'completed'
    render(<WorkoutPage />)
    expect(screen.getByText(/sesión finalizada/i)).toBeInTheDocument()
  })

  it('removes the routine review after a session is completed', () => {
    workoutMocks.sessionStatus = 'completed'
    render(<WorkoutPage />)
    expect(screen.queryByRole('button', { name: 'Actualizar rutina con esta sesión' })).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: /Press.*60/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Finalizar sesion' })).toBeInTheDocument()
  })

  it('updates the routine from saved history before rendering warmup and progression values', async () => {
    workoutMocks.weightIncreaseRecommendations = [weightIncreaseRecommendation]
    let resolveSync!: () => void
    const syncPending = new Promise<void>((resolve) => { resolveSync = resolve })
    vi.mocked(applyLastCompletedSessionToRoutine).mockImplementationOnce(async () => {
      await syncPending
      exercise.currentWeightKg = 80
      exercise.warmupProtocol = 'hypertrophy'
    })

    render(<WorkoutPage />)

    await waitFor(() => expect(applyLastCompletedSessionToRoutine).toHaveBeenCalledWith({ date: '2026-07-20', dayId: day.id, routineId: routine.id }))
    expect(await screen.findByRole('status')).toHaveTextContent('Actualizando la rutina con el historial')
    resolveSync()
    expect(await screen.findByText('Listo para subir peso')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Calentamiento'))
    const warmup = screen.getByText('Calentamiento').closest('details')
    expect(warmup).toHaveTextContent('40 kg')
    expect(warmup).toHaveTextContent('10 reps')
    expect(warmup).toHaveTextContent('56 kg')
    expect(warmup).toHaveTextContent('5 reps')
  })

  it('uses the latest saved session weight for warmups without changing the routine goals', () => {
    exercise.warmupProtocol = 'hypertrophy'
    workoutMocks.sessionExercises = [{ ...exercise, currentWeightKg: 60 }]
    workoutMocks.lastSessionReferences = new Map([[exercise.id, {
      date: '2026-07-19',
      sets: [{ dropSets: [], set: { ...setLog, weightKg: 72.5 } }],
    }]])

    render(<WorkoutPage />)

    fireEvent.click(screen.getByText('Calentamiento'))
    const warmup = screen.getByText('Calentamiento').closest('details')
    expect(warmup).toHaveTextContent('36.5 kg')
    expect(warmup).toHaveTextContent('51 kg')
    expect(exercise).toMatchObject({ targetSets: 4, repsMin: 8, repsMax: 10, recommendedRir: 2 })
  })

  it('evaluates weight increase using the current routine goals instead of an old session snapshot', () => {
    workoutMocks.sessionExercises = [{ ...exercise, targetSets: 1, repsMin: 14, repsMax: 14, recommendedRir: 0 }]
    workoutMocks.weightIncreaseRecommendations = [weightIncreaseRecommendation]

    render(<WorkoutPage />)

    expect(screen.getByText('Listo para subir peso')).toBeInTheDocument()
    expect(workoutMocks.receivedProgressionGoals.find((goals) => goals.id === exercise.id)).toMatchObject({
      targetSets: 4,
      repsMin: 8,
      repsMax: 10,
      recommendedRir: 2,
    })
  })

  it('reports when history cannot update the routine', async () => {
    workoutMocks.hasSession = false
    vi.mocked(applyLastCompletedSessionToRoutine).mockRejectedValueOnce(new Error('No se pudo guardar el historial'))

    render(<WorkoutPage />)

    expect(await screen.findByRole('status')).toHaveTextContent('No se pudo guardar el historial')
  })

  it.each(['draft', 'completed'] as const)('syncs saved history when today has a %s session', async (status) => {
    workoutMocks.sessionStatus = status
    render(<WorkoutPage />)
    await waitFor(() => expect(applyLastCompletedSessionToRoutine).toHaveBeenCalledWith({ date: '2026-07-20', dayId: day.id, routineId: routine.id }))
  })

  it('keeps secondary state statistics collapsed until requested', () => {
    render(<WorkoutPage />)
    const summary = screen.getByText('Estados del entrenamiento')
    expect(summary.closest('details')).not.toHaveAttribute('open')
    fireEvent.click(summary)
    expect(summary.closest('details')).toHaveAttribute('open')
  })

  it('opens exercise options in a focused sheet and restores focus on close', () => {
    render(<WorkoutPage />)
    const options = screen.getByRole('button', { name: 'Opciones de Press inclinado' })
    const instructions = screen.getAllByRole('button', { name: 'Ver indicaciones de Press inclinado' })[0]!
    expect(options.parentElement).toBe(instructions.parentElement)
    expect(options).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(options)
    expect(options).toHaveAttribute('aria-expanded', 'true')
    const sheet = screen.getByRole('dialog', { name: 'Opciones del ejercicio' })
    expect(sheet).toHaveTextContent('Press inclinado')
    expect(sheet).toContainElement(document.activeElement as HTMLElement)
    expect(screen.getByRole('button', { name: 'Omitir ejercicio' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar opciones del ejercicio' }))
    expect(options).toHaveAttribute('aria-expanded', 'false')
    expect(options).toHaveFocus()
  })

  it('closes exercise options with Escape without discarding the catalog selection', () => {
    render(<WorkoutPage />)
    const options = screen.getByRole('button', { name: 'Opciones de Press inclinado' })
    fireEvent.click(options)
    fireEvent.click(screen.getByText('Adaptar esta sesión'))
    fireEvent.change(screen.getByLabelText('Ejercicio del catálogo'), { target: { value: 'catalog-extra' } })
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Opciones del ejercicio' }), { key: 'Escape' })
    expect(options).toHaveFocus()
    fireEvent.click(options)
    expect(screen.getByLabelText('Ejercicio del catálogo')).toHaveValue('catalog-extra')
  })

  it('keeps keyboard focus on visible controls in the options sheet', () => {
    render(<WorkoutPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Opciones de Press inclinado' }))
    const close = screen.getByRole('button', { name: 'Cerrar opciones del ejercicio' })
    expect(close).toHaveFocus()
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })
    expect(screen.getByText('Adaptar esta sesión').closest('summary')).toHaveFocus()
  })

  it('collapses the same exercise and expands it again without changing the current exercise', () => {
    render(<WorkoutPage />)
    const row = screen.getByRole('button', { name: 'Ver series de Press inclinado' })
    expect(row).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(row)
    expect(row).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('heading', { level: 2, name: 'Press inclinado' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Editar serie 1 de Press inclinado' })).not.toBeInTheDocument()
    fireEvent.click(row)
    expect(row).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: 'Editar serie 1 de Press inclinado' })).toBeInTheDocument()
  })

  it('shows the exercise summary and set actions inside its expanded card', () => {
    render(<WorkoutPage />)
    const row = screen.getByRole('button', { name: 'Ver series de Press inclinado' })
    if (row.getAttribute('aria-expanded') !== 'true') fireEvent.click(row)
    expect(screen.getByText('Resumen del ejercicio')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Editar serie 1 de Press inclinado' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Duplicar serie 1 de Press inclinado' })).toBeInTheDocument()
  })

  it('includes drop sets in the exercise volume and displays their details', () => {
    workoutMocks.dropSets = [{ ...referenceDropSet, setLogId: setLog.id }]
    render(<WorkoutPage />)
    expect(screen.getByText('840 kg')).toBeInTheDocument()
    expect(screen.getByText('Drop 1 · 45 kg × 8 · RIR 3')).toBeInTheDocument()
  })

  it('expands a different exercise after the current row is collapsed', () => {
    render(<WorkoutPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Ver series de Press inclinado' }))
    const next = screen.getByRole('button', { name: 'Ver series de Remo T' })
    fireEvent.click(next)
    expect(next).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('heading', { level: 2, name: 'Remo T' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ver series de Press inclinado' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('navigates to the next exercise without skipping it', () => {
    render(<WorkoutPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Ir al siguiente ejercicio' }))
    expect(screen.getByRole('heading', { level: 2, name: otherExercise.name })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Regresar al ejercicio anterior' })).toBeEnabled()
  })

  it('restores the exercise order saved for the session', () => {
    workoutMocks.sessionExercises = [otherExercise, exercise]
    render(<WorkoutPage />)
    expect(screen.getByRole('heading', { level: 2, name: otherExercise.name })).toBeInTheDocument()
  })

  it('offers a way to continue an unfinished session from an earlier date', () => {
    workoutMocks.setLogs = []
    workoutMocks.pendingSessions = [{ id: 'old', routineId: 'routine-1', dayId: 'day-1', date: '2026-07-19', notes: '', displayUnit: 'kg', status: 'draft', createdAt: '2026-07-19', updatedAt: '2026-07-19' }]
    render(<WorkoutPage />)
    expect(screen.getByText('Sesión pendiente')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Continuar sesión del 2026-07-19/ }))
    expect(screen.getByText(/2026-07-19/)).toBeInTheDocument()
  })

  it('keeps continuing an older session disabled while today has open sets', () => {
    workoutMocks.pendingSessions = [{ id: 'old', routineId: 'routine-1', dayId: 'day-1', date: '2026-07-19', notes: '', displayUnit: 'kg', status: 'draft', createdAt: '2026-07-19', updatedAt: '2026-07-19' }]
    render(<WorkoutPage />)
    expect(screen.getByRole('button', { name: /Continuar sesión del 2026-07-19/ })).toBeDisabled()
  })

  it('moves an exercise within the current session', async () => {
    render(<WorkoutPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Opciones de Press inclinado' }))
    fireEvent.click(screen.getByText('Orden de esta sesión'))
    fireEvent.click(screen.getByRole('button', { name: 'Mover ejercicio después' }))
    expect(await screen.findByText('Orden de sesión actualizado')).toBeInTheDocument()
  })

  it('adds an occasional exercise to the current session', async () => {
    render(<WorkoutPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Opciones de Press inclinado' }))
    fireEvent.click(screen.getByText('Adaptar esta sesión'))
    fireEvent.change(screen.getByLabelText('Ejercicio del catálogo'), { target: { value: 'catalog-extra' } })
    fireEvent.click(screen.getByRole('button', { name: 'Agregar a esta sesión' }))
    expect(await screen.findByText('Ejercicio agregado a la sesión')).toBeInTheDocument()
  })

  it('keeps a worked exercise accessible when selecting a replacement', async () => {
    render(<WorkoutPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Opciones de Press inclinado' }))
    fireEvent.click(screen.getByText('Adaptar esta sesión'))
    fireEvent.change(screen.getByLabelText('Ejercicio del catálogo'), { target: { value: 'catalog-extra' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sustituir ejercicio' }))
    await waitFor(() => expect(updateSessionExercisePlan).toHaveBeenCalled())
    const input = vi.mocked(updateSessionExercisePlan).mock.calls[0]![0]
    expect(input.exercises.map((item) => item.id)).toContain(exercise.id)
    expect(input.exercises.some((item) => item.sourceExerciseId === 'catalog-extra')).toBe(true)
  })

  it('offers restoration for a skipped exercise', async () => {
    workoutMocks.exerciseSkipped = true
    render(<WorkoutPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Opciones de Press inclinado' }))
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar ejercicio' }))
    expect(await screen.findByText('Ejercicio restaurado')).toBeInTheDocument()
  })

  it('does not submit an omission twice while saving', () => {
    vi.mocked(skipRoutineExerciseForDay).mockImplementationOnce(() => new Promise(() => {}))
    render(<WorkoutPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Opciones de Press inclinado' }))
    const button = screen.getByRole('button', { name: 'Omitir ejercicio' })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(skipRoutineExerciseForDay).toHaveBeenCalledTimes(1)
  })

  it('allows saving a personal note for the current exercise', async () => {
    render(<WorkoutPage />)
    fireEvent.change(screen.getByLabelText('Nota del ejercicio'), { target: { value: 'Buena técnica' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar nota del ejercicio' }))
    expect(await screen.findByText('Nota guardada')).toBeInTheDocument()
  })

  it('allows saving a note for the session', async () => {
    render(<WorkoutPage />)
    fireEvent.change(screen.getByLabelText('Nota de la sesión'), { target: { value: 'Buen entrenamiento' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar nota de la sesión' }))
    expect(await screen.findByText('Nota de sesión guardada')).toBeInTheDocument()
  })

  it('registers a suggested warmup separately from main sets', async () => {
    exercise.warmupProtocol = 'hypertrophy'
    render(<WorkoutPage />)
    expect(screen.getByText('Calentamiento').closest('details')).not.toHaveAttribute('open')
    fireEvent.click(screen.getByText('Calentamiento'))
    expect(screen.getByText('Calentamiento').closest('details')).toHaveAttribute('open')
    fireEvent.click(screen.getByRole('button', { name: 'Registrar calentamiento 1' }))
    expect(await screen.findByText('Calentamiento registrado')).toBeInTheDocument()
  })

  it('does not register the same warmup twice while saving', () => {
    exercise.warmupProtocol = 'hypertrophy'
    vi.mocked(registerWarmupForExercise).mockImplementationOnce(() => new Promise(() => {}))
    render(<WorkoutPage />)
    fireEvent.click(screen.getByText('Calentamiento'))
    const button = screen.getByRole('button', { name: 'Registrar calentamiento 1' })
    fireEvent.click(button)
    expect(button).toBeDisabled()
    fireEvent.click(button)
    expect(registerWarmupForExercise).toHaveBeenCalledTimes(1)
  })

  it('shows an existing warmup with an edit action', () => {
    workoutMocks.setLogs = [{ ...setLog, id: 'warmup-1', kind: 'warmup', weightKg: 30 }]
    render(<WorkoutPage />)
    fireEvent.click(screen.getByText('Calentamiento'))
    expect(screen.getByRole('button', { name: 'Editar calentamiento 1' })).toBeInTheDocument()
  })

  it('explains when Health Connect completes a read without published records', async () => {
    workoutMocks.healthEnabled = true

    render(<WorkoutPage />)

    const syncButton = await screen.findByRole('button', { name: 'Sincronizar salud' })
    fireEvent.click(syncButton)

    await waitFor(() => {
      expect(screen.getByText('No hay sesiones para sincronizar')).toBeInTheDocument()
    })
  })

  it('completes current session', async () => {
    render(<WorkoutPage />)

    fireEvent.click(screen.getAllByRole('button', { name: /Finalizar sesion/i })[0]!)

    expect(completeSessionForDay).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Revisar entrenamiento' })).toContainElement(document.activeElement as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar finalización' }))

    await waitFor(() => {
      expect(completeSessionForDay).toHaveBeenCalledWith(
        expect.objectContaining({
          dayId: 'day-1',
          routineId: 'routine-1',
        }),
      )
    })
  })

  it('includes previously logged exercises in the review after a substitution', () => {
    workoutMocks.sessionExercises = [otherExercise]
    render(<WorkoutPage />)
    fireEvent.click(screen.getByRole('button', { name: /Finalizar sesion/i }))
    expect(screen.getByRole('dialog', { name: 'Revisar entrenamiento' })).toHaveTextContent('Press inclinado')
  })

  it('shows active weight increase recommendation', () => {
    workoutMocks.weightIncreaseRecommendations = [weightIncreaseRecommendation]

    render(<WorkoutPage />)

    expect(screen.getByText('Listo para subir peso')).toBeInTheDocument()
    expect(screen.getAllByText('Press inclinado').length).toBeGreaterThan(0)
    expect(screen.getByText('+2.5 kg')).toBeInTheDocument()
  })

  it('applies active deload targets to the current workout', async () => {
    workoutMocks.deloadOverview = {
      anchorDate: '2026-07-01',
      cooldownUntil: null,
      currentCycle: {
        completedAt: null,
        createdAt: '2026-07-20T00:00:00.000Z',
        id: 'deload-active',
        scheduledStartDate: null,
        skippedAt: null,
        startedAt: '2026-07-20',
        status: 'active',
        suggestedAt: null,
        updatedAt: '2026-07-20T00:00:00.000Z',
      },
      daysRemaining: 5,
      firstLogDate: '2026-07-01',
      lastCompletedDate: null,
      phase: 'active',
      seriesReductionPercent: 50,
      shouldNotify: false,
      weeksSinceAnchor: 6,
      weightReductionPercent: 80,
    }

    render(<WorkoutPage />)

    expect(screen.getByText('Modo deload activo')).toBeInTheDocument()
    expect(screen.getByText('5 dias restantes')).toBeInTheDocument()
    expect(screen.getByText('Peso deload')).toBeInTheDocument()
    expect(screen.getByText('48 kg')).toBeInTheDocument()
    expect(screen.getByText('Series deload').closest('div')).toHaveTextContent('2')

    expect(screen.getByRole('button', { name: 'Finalizar deload' })).toBeEnabled()
  })
  it('shows barbell load note on the current exercise card', () => {
    render(<WorkoutPage />)

    expect(screen.getByText('Discos: 20 + 10 kg por lado - Total con barra: 80 kg')).toBeInTheDocument()
  })

  it('does not show plate calculator for dumbbells', () => {
    exercise.equipment = 'Mancuerna'
    exercise.loadMode = 'single'
    exercise.barWeightKg = 0

    render(<WorkoutPage />)

    expect(screen.queryByText(/Discos:/i)).not.toBeInTheDocument()
  })

  it('hides weight increase recommendation for a different exercise', () => {
    workoutMocks.weightIncreaseRecommendations = [{ ...weightIncreaseRecommendation, exerciseId: 'exercise-otro', exerciseName: 'Remo T' }]

    render(<WorkoutPage />)

    expect(screen.queryByText('Listo para subir peso')).not.toBeInTheDocument()
    expect(screen.queryByText('+2.5 kg')).not.toBeInTheDocument()
  })

  it('shows the last-session reference for the current exercise', () => {
    workoutMocks.lastSessionReferences = new Map([
      [
        exercise.id,
        {
          date: '2026-07-18',
          sets: [{ dropSets: [referenceDropSet], set: referenceSetLog }],
        },
      ],
    ])

    render(<WorkoutPage />)

    expect(screen.getByText('Ultima sesion')).toBeInTheDocument()
    expect(screen.getByText('18 jul')).toBeInTheDocument()
    expect(screen.getByText('Referencia')).toBeInTheDocument()
    const disclosure = screen.getByText('Ultima sesion').closest('details')
    expect(disclosure).not.toBeNull()
    expect(disclosure).not.toHaveAttribute('open')
    fireEvent.click(screen.getByText('Ultima sesion'))
    expect(disclosure).toHaveAttribute('open')
    expect(screen.getByText('Serie 1 - 62.5 kg - 9 reps - RIR 2')).toBeInTheDocument()
    expect(screen.getByText('Drop 1 - 45 kg - 8 reps - RIR 3')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Ultima sesion'))
    expect(disclosure).not.toHaveAttribute('open')
  })

  it('shows an empty last-session reference state for exercises without day-scoped history', () => {
    render(<WorkoutPage />)
    fireEvent.click(screen.getByText('Ultima sesion'))
    expect(screen.getByText('Primera vez con este ejercicio en este dia')).toBeInTheDocument()
  })

  it('does not render edit or delete controls inside the last-session reference', () => {
    workoutMocks.lastSessionReferences = new Map([
      [
        exercise.id,
        {
          date: '2026-07-18',
          sets: [{ dropSets: [], set: referenceSetLog }],
        },
      ],
    ])

    render(<WorkoutPage />)

    const referenceBlock = screen.getByText('Ultima sesion').closest('section')
    expect(referenceBlock).not.toBeNull()
    expect(referenceBlock).not.toHaveTextContent(/Editar/i)
    expect(referenceBlock).not.toHaveTextContent(/Eliminar/i)
    expect(screen.queryByRole('button', { name: /Editar serie .*ultima/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Eliminar serie .*ultima/i })).not.toBeInTheDocument()
  })
  it('opens exercise indication notes from the info button', () => {
    render(<WorkoutPage />)

    expect(screen.queryByText(exercise.technicalNotes)).not.toBeInTheDocument()

    fireEvent.click(screen.getAllByRole('button', { name: /Ver indicaciones de Press inclinado/i })[0]!)

    expect(screen.getByRole('heading', { name: 'Indicaciones' })).toBeInTheDocument()
    expect(screen.getByText(exercise.technicalNotes)).toBeInTheDocument()
  })

  it('shows registered sets inside the selected exercise only', () => {
    render(<WorkoutPage />)

    expect(screen.getByText('Serie 1 - 60 kg - 8 reps - RIR 1')).toBeInTheDocument()
    expect(screen.queryByText('Serie 1 - 80 kg - 6 reps - RIR 2')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Ver series de Remo T/i }))

    expect(screen.getByText('Serie 1 - 80 kg - 6 reps - RIR 2')).toBeInTheDocument()
    expect(screen.queryByText('Serie 1 - 60 kg - 8 reps - RIR 1')).not.toBeInTheDocument()
  })

  it('shows the current exercise sets next to its primary registration action', () => {
    render(<WorkoutPage />)
    const current = screen.getByRole('heading', { level: 2, name: 'Press inclinado' }).closest('section')
    expect(current).toHaveTextContent('Serie 1 - 60 kg')
    expect(current).not.toHaveTextContent('Registrar')
    expect(current).toHaveTextContent('1 / 4')
  })

  it('offers session completion on each transition to all exercises done', () => {
    const view = render(<WorkoutPage />)
    expect(screen.queryByRole('dialog', { name: /Revisar entrenamiento/i })).not.toBeInTheDocument()
    workoutMocks.allDone = true
    view.rerender(<WorkoutPage />)
    expect(screen.getByRole('dialog', { name: /Revisar entrenamiento/i })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Volver a editar' }))
    expect(completeSessionForDay).not.toHaveBeenCalled()
    workoutMocks.allDone = false
    view.rerender(<WorkoutPage />)
    workoutMocks.allDone = true
    view.rerender(<WorkoutPage />)
    expect(screen.getByRole('dialog', { name: /Revisar entrenamiento/i })).toBeInTheDocument()
  })

  it('opens a prefilled copy of the last set without saving it automatically', () => {
    render(<WorkoutPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Repetir última serie' }))
    expect(screen.getByRole('dialog', { name: /Registrar Press inclinado/ })).toBeInTheDocument()
    expect(screen.getByLabelText('KG')).toHaveValue(60)
  })

  it('edits a set from the active exercise context', async () => {
    render(<WorkoutPage />)
    fireEvent.click(screen.getByRole('button', { name: /Editar serie 1 de Press inclinado/i }))
    fireEvent.click(screen.getByRole('button', { name: /Guardar cambios/i }))

    await waitFor(() => {
      expect(updateSetWithDrops).toHaveBeenCalledWith('set-1', expect.objectContaining({ main: { reps: 8, rir: 1, weightKg: 60 } }))
    })
  })

  it('opens a selected set as an editable duplicate from its action menu', () => {
    render(<WorkoutPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Duplicar serie 1 de Press inclinado' }))
    expect(screen.getByRole('dialog', { name: /Registrar Press inclinado/ })).toBeInTheDocument()
    expect(screen.getByLabelText('KG')).toHaveValue(60)
  })

  it('shows accessible actions for each set', () => {
    render(<WorkoutPage />)
    expect(screen.getByRole('button', { name: 'Editar serie 1 de Press inclinado' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Duplicar serie 1 de Press inclinado' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Eliminar serie 1 de Press inclinado' })).toBeInTheDocument()
  })

  it('deletes a set from the active exercise context', async () => {
    render(<WorkoutPage />)
    fireEvent.click(screen.getByRole('button', { name: /Eliminar serie 1 de Press inclinado/i }))

    await waitFor(() => {
      expect(confirmDanger).toHaveBeenCalledWith('Eliminar serie', 'Se borrara esta serie y sus drop sets.')
      expect(deleteMainSet).toHaveBeenCalledWith('set-1')
    })
  })

  it('keeps a manually selected workout day after same-day reload', () => {
    workoutMocks.setLogs = []

    render(<WorkoutPage />)
    fireEvent.click(screen.getByRole('button', { name: /Cambiar rutina/i }))
    fireEvent.change(screen.getByLabelText(/Dia de entrenamiento/i), { target: { value: 'day-2' } })
    cleanup()

    render(<WorkoutPage />)

    expect(screen.getByText('Mi rutina actual - Dia 2')).toBeInTheDocument()
  })

  it('uses the weekday default when the stored manual day belongs to a previous date', () => {
    window.localStorage.setItem(
      'arsen.workoutDaySelection.v1',
      JSON.stringify({ date: '2026-07-19', selectionsByRoutineId: { 'routine-1': 'day-2' } }),
    )

    render(<WorkoutPage />)

    expect(screen.getByText('Mi rutina actual - Dia 1')).toBeInTheDocument()
  })

  it('shows when the manually selected day is off calendar', () => {
    workoutMocks.setLogs = []

    render(<WorkoutPage />)
    fireEvent.click(screen.getByRole('button', { name: /Cambiar rutina/i }))
    fireEvent.change(screen.getByLabelText(/Dia de entrenamiento/i), { target: { value: 'day-2' } })

    expect(screen.getByText('Fuera de calendario')).toBeInTheDocument()
  })

  it('blocks routine changes in the sheet when today has registered sets', () => {
    render(<WorkoutPage />)
    fireEvent.click(screen.getByRole('button', { name: /Cambiar rutina/i }))
    const routineSelect = screen.getByLabelText(/Rutina activa/i)

    expect(routineSelect).toBeDisabled()
    expect(screen.getByText(/No puedes cambiar este entreno/i)).toBeInTheDocument()
    fireEvent.change(routineSelect, { target: { value: 'routine-2' } })
    expect(setActiveRoutine).not.toHaveBeenCalled()
  })

  it('blocks routine changes when today has any registered set', () => {
    workoutMocks.setLogs = [{ ...setLog, kind: 'warmup' }]

    render(<WorkoutPage />)
    fireEvent.click(screen.getByRole('button', { name: /Cambiar rutina/i }))

    expect(screen.getByLabelText(/Rutina activa/i)).toBeDisabled()
    expect(screen.getByText(/No puedes cambiar este entreno/i)).toBeInTheDocument()
  })

  it('blocks day changes in the sheet when today has registered sets', () => {
    render(<WorkoutPage />)
    fireEvent.click(screen.getByRole('button', { name: /Cambiar rutina/i }))
    const daySelect = screen.getByLabelText(/Dia de entrenamiento/i)

    expect(daySelect).toBeDisabled()
    fireEvent.change(daySelect, { target: { value: 'day-2' } })
    expect(screen.getByText('Mi rutina actual - Dia 1')).toBeInTheDocument()
  })

  it('changes routine when today has no registered sets', async () => {
    workoutMocks.setLogs = []

    render(<WorkoutPage />)
    fireEvent.click(screen.getByRole('button', { name: /Cambiar rutina/i }))
    fireEvent.change(screen.getByLabelText(/Rutina activa/i), { target: { value: 'routine-2' } })

    await waitFor(() => {
      expect(setActiveRoutine).toHaveBeenCalledWith('routine-2')
    })
  })

  it('allows routine changes after finishing today session even if it has registered sets', async () => {
    workoutMocks.sessionStatus = 'completed'

    render(<WorkoutPage />)
    fireEvent.click(screen.getByRole('button', { name: /Cambiar rutina/i }))
    const routineSelect = screen.getByLabelText(/Rutina activa/i)

    expect(routineSelect).not.toBeDisabled()
    fireEvent.change(routineSelect, { target: { value: 'routine-2' } })

    await waitFor(() => {
      expect(setActiveRoutine).toHaveBeenCalledWith('routine-2')
    })
  })

  it('selects the next logical rotation day from the sheet action', () => {
    workoutMocks.setLogs = []
    workoutMocks.rotationStatus = {
      daysWithoutTraining: 0,
      missedScheduledDay: false,
      nextDay: day2,
      sessionsWithMainSets: [],
      shouldShow: false,
    }

    render(<WorkoutPage />)
    fireEvent.click(screen.getByRole('button', { name: /Cambiar rutina/i }))
    fireEvent.click(screen.getByRole('button', { name: /Continuar con el siguiente dia/i }))

    expect(screen.getByText('Mi rutina actual - Dia 2')).toBeInTheDocument()
  })

  it('offers undo after changing day', () => {
    workoutMocks.setLogs = []

    render(<WorkoutPage />)
    fireEvent.click(screen.getByRole('button', { name: /Cambiar rutina/i }))
    fireEvent.change(screen.getByLabelText(/Dia de entrenamiento/i), { target: { value: 'day-2' } })

    expect(screen.getByText(/Antes: Mi rutina actual - Dia 1/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Deshacer/i }))
    expect(screen.getByText('Mi rutina actual - Dia 1')).toBeInTheDocument()
  })

  it('dismisses the undo alert without reverting the selection', () => {
    workoutMocks.setLogs = []

    render(<WorkoutPage />)
    fireEvent.click(screen.getByRole('button', { name: /Cambiar rutina/i }))
    fireEvent.change(screen.getByLabelText(/Dia de entrenamiento/i), { target: { value: 'day-2' } })

    fireEvent.click(screen.getByRole('button', { name: /Quitar aviso de cambio/i }))

    expect(screen.queryByText(/Antes: Mi rutina actual - Dia 1/i)).not.toBeInTheDocument()
    expect(screen.getByText('Mi rutina actual - Dia 2')).toBeInTheDocument()
  })

  it('shows missed-training notice with action to resume the logical next day', () => {
    workoutMocks.setLogs = []
    workoutMocks.rotationStatus = {
      daysWithoutTraining: 3,
      missedScheduledDay: false,
      nextDay: day2,
      sessionsWithMainSets: [],
      shouldShow: true,
    }

    render(<WorkoutPage />)

    expect(screen.getByText(/Llevas 3 dias sin entrenar/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Retomar Dia 2/i }))
    expect(screen.getByText('Mi rutina actual - Dia 2')).toBeInTheDocument()
  })

  it('does not show missed-training notice again after dismissal on the same date', () => {
    workoutMocks.rotationStatus = {
      daysWithoutTraining: 3,
      missedScheduledDay: false,
      nextDay: day2,
      sessionsWithMainSets: [],
      shouldShow: true,
    }

    render(<WorkoutPage />)
    fireEvent.click(screen.getByRole('button', { name: /Descartar aviso de dias faltantes/i }))
    cleanup()
    render(<WorkoutPage />)

    expect(screen.queryByText(/Llevas 3 dias sin entrenar/i)).not.toBeInTheDocument()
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
  targetSets: 4,
  technicalNotes: 'Mantén escapulas juntas y baja con control.',
  updatedAt: '2026-07-20T00:00:00.000Z',
  warmupProtocol: '',
  warmupSets: 2,
}

const otherExercise: RoutineExercise = {
  ...exercise,
  canonicalName: 'remo-t',
  id: 'exercise-2',
  mainMuscle: 'Espalda',
  name: 'Remo T',
  order: 1,
}

const day = {
  createdAt: '2026-07-20T00:00:00.000Z',
  description: 'Upper',
  id: 'day-1',
  name: 'Dia 1',
  order: 0,
  routineId: 'routine-1',
  updatedAt: '2026-07-20T00:00:00.000Z',
  weekday: 1,
} as const

const day2 = {
  ...day,
  description: 'Lower',
  id: 'day-2',
  name: 'Dia 2',
  order: 1,
  weekday: 2,
} as const

const day2Exercise: RoutineExercise = {
  ...exercise,
  canonicalName: 'sentadilla',
  dayId: day2.id,
  id: 'exercise-3',
  mainMuscle: 'Piernas',
  name: 'Sentadilla',
  order: 0,
}

const routine = {
  createdAt: '2026-07-20T00:00:00.000Z',
  id: 'routine-1',
  isActive: true,
  name: 'Mi rutina actual',
  updatedAt: '2026-07-20T00:00:00.000Z',
}

const exerciseLog: ExerciseLog = {
  createdAt: '2026-07-20T00:00:00.000Z',
  id: 'exercise-log-1',
  notes: '',
  routineExerciseId: exercise.id,
  sessionId: 'session-1',
  snapshot: {
    canonicalName: exercise.canonicalName,
    barWeightKg: exercise.barWeightKg,
    equipment: exercise.equipment,
    loadMode: exercise.loadMode,
    mainMuscle: exercise.mainMuscle,
    name: exercise.name,
    recommendedRir: exercise.recommendedRir,
    repsMax: exercise.repsMax,
    repsMin: exercise.repsMin,
    restSeconds: exercise.restSeconds,
    targetSets: exercise.targetSets,
  },
  state: 'in_progress',
  updatedAt: '2026-07-20T00:00:00.000Z',
}

const routine2 = {
  ...routine,
  id: 'routine-2',
  isActive: false,
  name: 'Rutina alterna',
}

const otherExerciseLog: ExerciseLog = {
  ...exerciseLog,
  id: 'exercise-log-2',
  routineExerciseId: otherExercise.id,
  snapshot: {
    ...exerciseLog.snapshot,
    canonicalName: otherExercise.canonicalName,
    mainMuscle: otherExercise.mainMuscle,
    name: otherExercise.name,
  },
}

const setLog: SetLog = {
  createdAt: '2026-07-20T00:00:00.000Z',
  displayUnit: 'kg',
  exerciseLogId: exerciseLog.id,
  id: 'set-1',
  kind: 'main',
  order: 0,
  reps: 8,
  rir: 1,
  updatedAt: '2026-07-20T00:00:00.000Z',
  weightKg: 60,
}

const referenceSetLog: SetLog = {
  ...setLog,
  createdAt: '2026-07-18T00:00:00.000Z',
  id: 'reference-set-1',
  reps: 9,
  rir: 2,
  updatedAt: '2026-07-18T00:00:00.000Z',
  weightKg: 62.5,
}

const referenceDropSet: DropSetLog = {
  createdAt: '2026-07-18T00:00:00.000Z',
  displayUnit: 'kg',
  id: 'reference-drop-1',
  order: 0,
  reps: 8,
  rir: 3,
  setLogId: referenceSetLog.id,
  updatedAt: '2026-07-18T00:00:00.000Z',
  weightKg: 45,
}
const otherSetLog: SetLog = {
  ...setLog,
  exerciseLogId: otherExerciseLog.id,
  id: 'set-2',
  reps: 6,
  rir: 2,
  weightKg: 80,
}

const weightIncreaseRecommendation: WeightIncreaseRecommendation = {
  currentWeightKg: 62.5,
  evidence: [
    { date: '2026-07-18', topSetLabel: '62.5 kg x 10 reps, RIR 2' },
    { date: '2026-07-20', topSetLabel: '62.5 kg x 10 reps, RIR 2' },
  ],
  exerciseId: exercise.id,
  exerciseName: exercise.name,
  reason: 'Ultimas 2 sesiones con 10+ reps y RIR 2+',
  suggestedIncreaseLabel: '+2.5 kg',
}

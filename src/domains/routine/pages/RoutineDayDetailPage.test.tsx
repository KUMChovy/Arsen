// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WeightIncreaseRecommendation } from '../../../shared/calculations/progression'
import type { LastSessionReference } from '../../workout/types'
import type { RoutineExercise } from '../types'
import { RoutineDayDetailPage } from './RoutineDayDetailPage'
import { applyLastCompletedSessionToRoutine, getOrCreateSessionForDay } from '../../workout/services'

const routineDayMocks = vi.hoisted(() => ({
  lastSessionReferences: new Map<string, LastSessionReference>(),
  receivedExerciseValues: [] as Array<Pick<RoutineExercise, 'currentWeightKg' | 'recommendedRir' | 'repsMax' | 'repsMin' | 'targetSets'>>,
  weightIncreaseRecommendations: [] as WeightIncreaseRecommendation[],
}))

vi.mock('../hooks', () => ({
  useExerciseAssets: () => [],
  useRoutineDayDetail: () => ({
    day: {
      description: 'Upper',
      id: 'day-1',
      name: 'Dia 1',
    },
    exercises: [exercise],
    routine: {
      id: 'routine-1',
      name: 'Mi rutina actual',
    },
  }),
}))

vi.mock('../../workout/hooks', () => ({
  useLastSessionReferencesForDay: () => routineDayMocks.lastSessionReferences,
  useWeightIncreaseRecommendations: (exercises: RoutineExercise[]) => {
    routineDayMocks.receivedExerciseValues = exercises
    return routineDayMocks.weightIncreaseRecommendations
  },
}))

vi.mock('../../workout/services', () => ({
  applyLastCompletedSessionToRoutine: vi.fn(() => Promise.resolve()),
  getOrCreateSessionForDay: vi.fn(() => Promise.resolve('session-1')),
}))
vi.mock('../../settings/services', () => ({ getAppSettings: vi.fn(() => Promise.resolve({ preferredUnit: 'kg' })) }))

describe('RoutineDayDetailPage', () => {
  afterEach(() => {
    cleanup()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    routineDayMocks.lastSessionReferences = new Map()
    routineDayMocks.receivedExerciseValues = []
    routineDayMocks.weightIncreaseRecommendations = []
  })

  it('shows weight increase signal in exercise summary', () => {
    routineDayMocks.weightIncreaseRecommendations = [weightIncreaseRecommendation]

    render(
      <MemoryRouter>
        <RoutineDayDetailPage />
      </MemoryRouter>,
    )

    expect(screen.getByText('Listo para subir peso: +2.5 kg')).toBeInTheDocument()
  })

  it('starts a session for the selected day and opens training with that day', async () => {
    render(<MemoryRouter initialEntries={['/rutina/dia/day-1']}><Routes><Route path="/rutina/dia/:dayId" element={<RoutineDayDetailPage />} /><Route path="/" element={<p>Entreno abierto</p>} /></Routes></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Iniciar entrenamiento' }))
    expect(await screen.findByText('Entreno abierto')).toBeInTheDocument()
    expect(getOrCreateSessionForDay).toHaveBeenCalledWith(expect.objectContaining({ dayId: 'day-1', routineId: 'routine-1', displayUnit: 'kg' }))
  })

  it('does not show weight increase signal without recommendation', () => {
    render(
      <MemoryRouter>
        <RoutineDayDetailPage />
      </MemoryRouter>,
    )

    expect(screen.queryByText(/Listo para subir peso/i)).not.toBeInTheDocument()
  })

  it('uses the latest completed history weight while keeping user targets', () => {
    routineDayMocks.lastSessionReferences = new Map([[exercise.id, {
      date: '2026-12-01',
      sets: [{ dropSets: [], set: { ...mainSet, weightKg: 72.5 } }],
    }]])

    render(<MemoryRouter><RoutineDayDetailPage /></MemoryRouter>)

    fireEvent.click(screen.getByRole('button', { name: /Press inclinado/i }))
    expect(screen.getByText('72.5 kg')).toBeInTheDocument()
    expect(routineDayMocks.receivedExerciseValues[0]).toMatchObject({
      currentWeightKg: 72.5,
      targetSets: exercise.targetSets,
      repsMin: exercise.repsMin,
      repsMax: exercise.repsMax,
      recommendedRir: exercise.recommendedRir,
    })
    expect(applyLastCompletedSessionToRoutine).toHaveBeenCalledWith(expect.objectContaining({ dayId: exercise.dayId, routineId: exercise.routineId }))
  })

  it('reacts when the latest session weight changes in history', () => {
    routineDayMocks.lastSessionReferences = new Map([[exercise.id, {
      date: '2026-12-01',
      sets: [{ dropSets: [], set: { ...mainSet, weightKg: 72.5 } }],
    }]])
    const view = render(<MemoryRouter><RoutineDayDetailPage /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: /Press inclinado/i }))
    expect(screen.getByText('72.5 kg')).toBeInTheDocument()

    routineDayMocks.lastSessionReferences = new Map([[exercise.id, {
      date: '2026-12-01',
      sets: [{ dropSets: [], set: { ...mainSet, weightKg: 77.5 } }],
    }]])
    view.rerender(<MemoryRouter><RoutineDayDetailPage /></MemoryRouter>)

    expect(screen.getByText('77.5 kg')).toBeInTheDocument()
  })

  it('opens warmup description from the expanded exercise detail', () => {
    render(
      <MemoryRouter>
        <RoutineDayDetailPage />
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByRole('button', { name: /Press inclinado/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Ver descripcion del calentamiento' }))

    expect(screen.getByText('Ejemplo con 100 kg de peso de trabajo.')).toBeInTheDocument()
  })
})

const exercise: RoutineExercise = {
  assetKind: null,
  bundledAssetId: null,
  canonicalName: 'press-inclinado',
  createdAt: '2026-07-20T00:00:00.000Z',
  customAssetId: null,
  currentWeightKg: 60,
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

const mainSet = {
  createdAt: '2026-12-01T00:00:00.000Z',
  displayUnit: 'kg' as const,
  exerciseLogId: 'log-1',
  id: 'set-1',
  kind: 'main' as const,
  order: 0,
  reps: 10,
  rir: 2,
  updatedAt: '2026-12-01T00:00:00.000Z',
  weightKg: 70,
}

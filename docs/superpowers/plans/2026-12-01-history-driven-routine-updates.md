# Actualización de rutina desde historial — Plan de implementación

> **Para agentes de implementación:** usar `superpowers:executing-plans` e implementar inline, tarea por tarea. Los pasos usan casillas (`- [ ]`) para seguimiento.

**Objetivo:** Eliminar la revisión manual al finalizar una sesión, actualizar la rutina desde la última sesión completada del mismo día y entregar una APK debug nueva.

**Arquitectura:** Un servicio del dominio workout derivará peso y objetivos desde la última sesión elegible y los guardará en `RoutineExercise` antes de iniciar una sesión nueva. La página consumirá los valores reactivos ya usados por calentamientos y recomendaciones, sin cambiar sus cálculos. La APK se generará con el comando Capacitor existente.

**Stack:** React 19, TypeScript, Dexie, Vitest, Capacitor Android y Gradle.

**Especificación:** `docs/superpowers/specs/2026-12-01-arsen-history-driven-routine-updates-design.md`

## Restricciones globales

- Sesiones nuevas toman como referencia la sesión completada anterior del mismo `routineId` y `dayId`.
- Solo series principales cuentan; la última serie principal actualiza el peso. `targetSets`, `repsMin`, `repsMax` y `recommendedRir` permanecen definidos por la persona.
- Sesiones existentes y snapshots históricos permanecen estables.
- Peso almacenado siempre en kg; la UI usa las conversiones existentes.
- Mantener validación y manejo de errores, interfaz es-MX y diseño mobile-first de hasta 360 px.
- Sin dependencias nuevas. Sin operaciones Git: la política del repositorio requiere aprobación separada para cada una.
- El calentamiento y el detalle de rutina reflejan el último peso completado; la progresión usa las metas actuales de `RoutineExercise`.

## Enfoque de revisión

- Una sesión de otro día, rutina, fecha futura o estado borrador no puede cambiar el peso: probar selección exacta de la sesión elegible en Task 1.
- Si no hay peso principal válido, conservar el peso actual y las metas de usuario en Task 1.
- Un día con sesión ya creada conserva snapshot y rutina, incluso si se reabre: probarlo en Tasks 1 y 2.
- Los drop sets no alteran el peso de referencia y una sincronización no cambia metas del usuario: probar sesión con series principales y drop sets en Task 1.
- Al refrescarse el peso, calentamiento y detalle usan el historial; progresión sigue usando las metas de la rutina: probar ambos consumidores en Task 2.

---

### Task 1: Derivar y guardar valores desde la última sesión completada

**Archivos:**
- Modificar: `src/domains/workout/services.ts`
- Modificar: `src/domains/workout/services.test.ts`

**Interfaces:**
- Produce: `applyLastCompletedSessionToRoutine(input: { date: string; dayId: string; routineId: string }): Promise<void>`
- La función sincroniza también si ya existe una sesión para la fecha solicitada; sus datos y snapshot permanecen intactos.
- Si hay una sesión completada anterior del mismo día/rutina, aplica por ejercicio únicamente el peso de la última serie principal.

- [x] **Paso 1: Escribir pruebas que fallen**
  - `applies the latest earlier completed day values from main sets only`: guarda solo el peso de la última serie principal y conserva series, repeticiones y RIR de la rutina.
  - `ignores other days, routines, future sessions and drafts`: confirma que no elige historial que no corresponde o no está completado.
  - `preserves routine values when the latest completed session has no valid main-set data`: cubre ejercicio ausente, series vacías y reps inválidas.
  - `updates from saved history when today has a draft and preserves its snapshot` y `updates immediately from a completed session on the requested date`: aplica el historial sin alterar snapshots existentes.
  - `does not rewrite unchanged derived values`: conserva `updatedAt` cuando los valores derivados ya coinciden.

- [x] **Paso 2: Ejecutar las pruebas y confirmar que fallan**
  - Ejecutar: `pnpm test src/domains/workout/services.test.ts`
  - Esperado: falla porque el nuevo servicio aún no existe.

- [x] **Paso 3: Implementar el servicio**
  - Validar fecha con `trainingDateSchema` y confirmar pertenencia de rutina/día.
  - Hacer la lectura y actualización en una transacción Dexie.
  - Elegir la sesión completada elegible por fecha descendente hasta incluir la fecha solicitada; ignorar sesiones futuras y borradores.
  - Excluir drop sets. Aplicar solo valores numéricos válidos y solo cuando cambien.

- [x] **Paso 4: Ejecutar la prueba y confirmar que pasa**
  - Ejecutar: `pnpm test src/domains/workout/services.test.ts`
  - Esperado: todas las pruebas de servicios workout pasan.

### Task 2: Conectar el flujo de entrenamiento, calentamientos y progresión

**Archivos:**
- Modificar: `src/domains/workout/pages/WorkoutPage.tsx`
- Modificar: `src/domains/workout/pages/WorkoutPage.test.tsx`
- Modificar: `src/domains/workout/services.ts`
- Modificar: `src/domains/workout/services.test.ts`
- Eliminar: `src/domains/workout/components/RoutineWeightReview.tsx`
- Eliminar: `src/domains/workout/components/RoutineWeightReview.test.tsx`
- Eliminar: `src/domains/workout/components/RoutineTargetReview.tsx`
- Eliminar: `src/domains/workout/components/RoutineTargetReview.test.tsx`
- Consumir: `applyLastCompletedSessionToRoutine` de Task 1.

- [x] **Paso 1: Escribir pruebas que fallen**
  - `syncs routine values when opening a new workout day`: invoca el servicio con fecha, día y rutina actuales cuando el progreso ya cargó y no hay sesión.
  - `syncs saved history when today has a draft/completed session`: invoca la sincronización aunque exista una sesión.
  - `does not offer routine review after finishing a session`: el botón y panel de cambios ya no se muestran, mientras la finalización normal se conserva.
  - `uses refreshed routine values for warmups and weight-increase recommendations`: el peso actualizado llega al calentamiento y las metas actuales de la rutina llegan a la recomendación de aumento.
  - `announces routine synchronization and reports a storage error`: el estado de carga y el error usan la región accesible existente.

- [x] **Paso 2: Ejecutar las pruebas y confirmar que fallan**
  - Ejecutar: `pnpm test src/domains/workout/pages/WorkoutPage.test.tsx`
  - Esperado: falla por ausencia de sincronización y porque el panel antiguo sigue visible.

- [x] **Paso 3: Implementar el flujo UI mínimo**
  - Añadir el efecto para sincronizar cuando historial, día y rutina estén cargados, incluso cuando exista una sesión.
  - Mostrar error recuperable si la persistencia falla.
  - Retirar estados, imports, tipos, botón y panel de propuestas de peso/objetivos, junto con componentes y servicios exclusivos del flujo retirado.
  - Quitar pruebas que cubrían la confirmación manual ya eliminada; conservar cobertura del comportamiento automático nuevo.
  - Mantener el calentamiento conectado al peso histórico y la recomendación conectada a las metas actuales de la rutina.

- [x] **Paso 4: Ejecutar las pruebas y confirmar que pasan**
  - Ejecutar: `pnpm test src/domains/workout/pages/WorkoutPage.test.tsx`
  - Esperado: todas las pruebas de WorkoutPage pasan.

### Task 3: Verificación de producto y APK Android

**Archivos:**
- Salida generada: `android/app/build/outputs/apk/debug/Arsen-v12-debug.apk`

- [x] **Paso 1: Ejecutar todas las pruebas**
  - Ejecutar: `pnpm test`
  - Esperado: suite completa pasa.

- [x] **Paso 2: Generar la APK**
  - Ejecutar: `pnpm cap:build`
  - Esperado: typecheck, build web, service worker, sincronización Capacitor y `assembleDebug` terminan con código 0.
  - Confirmar que existe `android/app/build/outputs/apk/debug/Arsen-v12-debug.apk`.

## Auto-revisión del plan

- Cobertura: el servicio, selección de historial, UI, integración con calentamiento/progresión, pruebas y APK tienen tareas explícitas.
- Interfaces: Task 1 produce la firma consumida por Task 2; Task 3 consume el repositorio integrado.
- Riesgos cubiertos: selección temporal y por día, historiales incompletos, sesiones existentes, drop sets, reactividad y build Android.
- Ejecución inline confirmada por la persona. No usar agentes, no crear worktrees y no hacer operaciones Git.

## Resultado de ejecución

- Se ejecutó Vitest directamente (`vitest run`) porque `pnpm` no pudo abrir el bloqueo de su almacén compartido en Windows. Resultado: 171 archivos pasaron, 7 omitidos; 1000 pruebas pasaron, 7 omitidas.
- `tsc -b --pretty false` pasó. `pnpm cap:build` generó la app web, sincronizó Capacitor y creó `android/app/build/outputs/apk/debug/Arsen-v12-debug.apk` (136,674,675 bytes; versión debug 1.0.0-v12, versionCode 20261137). Conserva el applicationId y certificado debug para actualizar instalaciones anteriores.
- `git diff --check` pasó; solo mostró avisos de normalización LF/CRLF.
- Seguimiento: el historial también se aplica al abrir el día si ya hay una sesión de hoy; se incluyen sesiones completadas de la fecha seleccionada y se mantiene intacto su snapshot. APK regenerada como v12 para actualizar v11. El historial edita y refresca peso sin sustituir las metas de la rutina.

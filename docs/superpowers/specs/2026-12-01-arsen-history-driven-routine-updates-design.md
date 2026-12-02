# Actualización de rutina desde historial

## Intención

Eliminar la revisión manual que aparece después de completar una sesión y mantener los valores de la rutina actualizados automáticamente a partir del historial. La rutina de un día debe reflejar al abrirlo los valores registrados en la sesión completada más reciente de ese mismo día, incluso si la fecha seleccionada ya tiene una sesión.

## Objetivo y límites

- Quitar el botón «Actualizar rutina con esta sesión», sus propuestas de peso y objetivos, y las pantallas para confirmarlas.
- Al abrir un día, tomar como referencia la sesión completada más reciente de la misma rutina y día, con fecha igual o anterior a la seleccionada.
- Para cada ejercicio con series principales válidas en esa referencia, guardar en `RoutineExercise` el peso de su última serie principal, el número de series y el rango mínimo/máximo de repeticiones observados.
- Hacer que el calentamiento use el peso de trabajo actualizado y que las recomendaciones de aumento de peso evalúen las series/repeticiones objetivo actualizadas.
- Si el historial no tiene datos válidos para un ejercicio, conservar sus valores actuales.
- No modificar sesiones históricas, sus snapshots, drop sets ni datos de otro día.
- La confirmación manual que finaliza la sesión se conserva; solo desaparece la revisión adicional que ofrecía copiar cambios a la rutina.

## Comportamiento propuesto

La actualización se realiza al cargar un día cuando el historial y la rutina ya están disponibles, aunque la fecha seleccionada ya tenga una sesión. Solo se consideran sesiones completadas con fecha igual o anterior a la fecha seleccionada. Se usan series principales ordenadas; los drop sets quedan fuera. El peso se toma de la última serie principal y las repeticiones válidas determinan el rango. El total de series principales determina `targetSets`.

Si existe una sesión para la fecha seleccionada, su contenido y snapshot permanecen estables; la sincronización solo modifica los valores de la rutina, nunca reescribe esa sesión. Si la sesión actual es un borrador, se usa la sesión completada anterior más reciente; si está completada, puede ser ella misma la referencia. Los campos de rutina solo se escriben cuando el valor derivado es válido y distinto del guardado. Como el calentamiento y la recomendación de progresión ya reciben los campos de `RoutineExercise`, ambos deben usar los valores actualizados al refrescarse la rutina; el calentamiento toma el nuevo peso de trabajo y la progresión los nuevos objetivos de series/repeticiones.

## Restricciones

- Mantener la arquitectura actual de dominios, Dexie y la separación entre repositorios, servicios y UI.
- Mantener el peso almacenado en kg; la conversión a lb sigue siendo responsabilidad de las utilidades actuales de unidades.
- Mantener el comportamiento de validación y protección contra cambios históricos inválidos.
- Interfaz y datos visibles permanecen en español (es-MX) y mobile-first.

## Decisiones asumidas

- «Último día de entreno» significa la sesión completada más reciente del mismo `routineId` y `dayId`, anterior a la fecha de la sesión nueva.
- La actualización afecta peso, cantidad de series y rango de repeticiones, que son los campos modificados por el flujo actual.
- El proceso es automático al abrir el día; también actualiza rutinas existentes desde el historial sin requerir otra sesión ni volver a registrar ejercicios. No aparece otro diálogo ni se pide confirmar cada ejercicio.
- No se cambian los algoritmos de calentamiento ni de progresión; ambos consumen los campos actualizados de la rutina mediante los flujos existentes.

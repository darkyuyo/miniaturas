<script setup lang="ts">
import { computed, onMounted, useTemplateRef } from 'vue';
import type { PropuestaVista } from '../../preload/api.ts';

const props = defineProps<{ propuesta: PropuestaVista }>();
defineEmits<{ cerrar: []; ejecutar: [] }>();
const dialogo = useTemplateRef('dialogo');
onMounted(() => dialogo.value!.showModal());

const lineas = computed(() =>
  props.propuesta.script.split('\n').map((texto, i) => ({
    texto,
    motivos: props.propuesta.sospechas.filter((s) => s.linea === i + 1).map((s) => s.motivo),
  })),
);
const cuantas = computed(() => new Set(props.propuesta.sospechas.map((s) => s.linea)).size);
</script>

<template>
  <dialog ref="dialogo" class="cambio" aria-labelledby="titulo-cambio" @close="$emit('cerrar')">
    <h2 id="titulo-cambio">Revisa el cambio antes de ejecutarlo</h2>
    <p>{{ propuesta.resumen }}</p>
    <p v-if="cuantas" class="error" role="alert">
      {{ cuantas === 1 ? 'Hay 1 línea' : `Hay ${cuantas} líneas` }} que un cambio de forma no debería necesitar. Si no sabes para qué sirven, descártalo.
    </p>
    <p v-else class="menor">No encontré nada sospechoso. La revisión automática no lo detecta todo: un script de Blender puede acceder a tu equipo.</p>
    <ol class="codigo" tabindex="0" aria-label="Script completo">
      <li v-for="(l, i) in lineas" :key="i" :class="{ sospechosa: l.motivos.length }">
        <code>{{ l.texto || ' ' }}</code>
        <strong v-if="l.motivos.length">⚠ {{ l.motivos.join('; ') }}</strong>
      </li>
    </ol>
    <footer>
      <button autofocus @click="dialogo!.close()">Descartar</button>
      <button :class="cuantas ? 'peligro' : 'principal'" @click="$emit('ejecutar')">{{ cuantas ? 'Ejecutar de todos modos' : 'Ejecutar y crear STL' }}</button>
    </footer>
  </dialog>
</template>

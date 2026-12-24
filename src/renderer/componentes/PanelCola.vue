<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import type { EstadoCola, EstadoTrabajo, Trabajo } from '../../core/cola.ts';
import { NOMBRE_MODELO, pedir, tiempo } from '../api.ts';

const props = defineProps<{ cola: EstadoCola }>();
defineEmits<{ ver: [carpeta: string] }>();

const ahora = ref(Date.now());
const reloj = setInterval(() => (ahora.value = Date.now()), 1000);
onBeforeUnmount(() => clearInterval(reloj));

const enCurso = (t: Trabajo) => t.estado === 'generando' || t.estado === 'cancelando';
const hayTerminados = computed(() => props.cola.trabajos.some((t) => t.estado !== 'pendiente' && !enCurso(t)));
const pendientes = computed(() => props.cola.trabajos.filter((t) => t.estado === 'pendiente').length);

const TEXTO: Record<EstadoTrabajo, string> = {
  pendiente: 'En espera',
  generando: 'Generando',
  cancelando: 'Cancelando; ComfyUI debe acabar el paso en curso',
  listo: 'Listo',
  error: 'Falló',
  cancelado: 'Cancelado',
};
const describir = (t: Trabajo) => {
  if (t.estado === 'generando') return t.etapa + (t.paso ? ` (${t.paso.valor}/${t.paso.max})` : '');
  if (t.estado === 'listo') return `Listo en ${tiempo(t.segundos ?? 0)}`;
  return TEXTO[t.estado];
};
</script>

<template>
  <section v-if="cola.trabajos.length" aria-labelledby="titulo-cola">
    <header>
      <h2 id="titulo-cola">Cola</h2>
      <button v-if="hayTerminados" class="texto" title="No borra ningún archivo" @click="pedir('cola:limpiar')">Quitar terminados</button>
    </header>
    <div v-if="cola.pausa && pendientes" class="pausa" role="alert">
      <span>Cola en pausa: ComfyUI no responde.</span>
      <button @click="pedir('cola:reanudar')">Reanudar</button>
    </div>
    <ul>
      <li v-for="t in cola.trabajos" :key="t.id" class="trabajo" :class="t.estado">
        <div class="fila">
          <span class="nombre" :title="t.imagen">{{ t.nombre }}</span>
          <button v-if="t.estado === 'pendiente' || t.estado === 'generando'" class="texto" @click="pedir('cola:cancelar', t.id)">Cancelar</button>
          <button v-else-if="t.estado === 'error' || t.estado === 'cancelado'" class="texto" @click="pedir('cola:reintentar', t.id)">Reintentar</button>
          <button v-else-if="t.carpeta" class="texto" @click="$emit('ver', t.carpeta)">Ver</button>
        </div>
        <div class="fila menor">
          <span>{{ NOMBRE_MODELO[t.modelo] }} · {{ describir(t) }}</span>
          <span v-if="enCurso(t) && t.inicio" class="reloj">{{ tiempo(Math.max(0, ahora - t.inicio) / 1000) }}</span>
        </div>
        <progress v-if="enCurso(t)" :value="t.paso?.valor" :max="t.paso?.max ?? 1" aria-label="Avance de la etapa" />
        <div v-if="t.error" class="error">
          <p>{{ t.error.mensaje }}</p>
          <details v-if="t.error.detalle">
            <summary>Detalle técnico</summary>
            <pre>{{ t.error.detalle }}</pre>
          </details>
        </div>
      </li>
    </ul>
  </section>
</template>

<script setup lang="ts">
import { onMounted, ref, useTemplateRef } from 'vue';
import type { Modelo } from '../../core/workflow.ts';
import type { Ajustes } from '../../preload/api.ts';

const props = defineProps<{ ajustes: Ajustes }>();
const emit = defineEmits<{ cerrar: []; guardado: [a: Ajustes] }>();

const dialogo = useTemplateRef('dialogo');
const puerto = ref(String(props.ajustes.config.puertoComfy ?? ''));
const carpeta = ref(props.ajustes.config.carpetaPersonajes ?? '');
const modelo = ref<Modelo>(props.ajustes.config.modelo ?? 'pixal3d');
const blender = ref(props.ajustes.config.rutaBlender ?? '');
const error = ref('');

onMounted(() => dialogo.value!.showModal());

// Los errores se muestran aquí: el aviso general quedaría tapado por el diálogo.
async function elegir() {
  const r = await window.api.pedir('ajustes:elegirCarpeta');
  if (!r.ok) error.value = r.error.mensaje;
  else if (r.valor) carpeta.value = r.valor;
}

async function elegirBlender() {
  const r = await window.api.pedir('ajustes:elegirBlender');
  if (!r.ok) error.value = r.error.mensaje;
  else if (r.valor) blender.value = r.valor;
}

async function guardar() {
  const { puertoComfy: _p, carpetaPersonajes: _c, rutaBlender: _b, ...resto } = props.ajustes.config;
  const p = puerto.value.trim();
  const r = await window.api.pedir('ajustes:guardar', {
    ...resto,
    modelo: modelo.value,
    // Se envía tal cual para que el proceso principal explique qué está mal.
    ...(p ? { puertoComfy: (/^\d+$/.test(p) ? Number(p) : p) as number } : {}),
    ...(blender.value ? { rutaBlender: blender.value } : {}),
    ...(carpeta.value ? { carpetaPersonajes: carpeta.value } : {}),
  });
  if (!r.ok) return void (error.value = r.error.mensaje);
  emit('guardado', r.valor);
  dialogo.value!.close();
}
</script>

<template>
  <dialog ref="dialogo" aria-labelledby="titulo-ajustes" @close="$emit('cerrar')">
    <form @submit.prevent="guardar">
      <h2 id="titulo-ajustes">Ajustes</h2>
      <label>
        Modelo al abrir la app
        <select v-model="modelo">
          <option value="pixal3d">Pixal3D</option>
          <option value="trellis2">TRELLIS.2</option>
        </select>
      </label>
      <label>
        Puerto de ComfyUI
        <input v-model="puerto" inputmode="numeric" placeholder="Detectar automáticamente" />
      </label>
      <div class="campo">
        <span id="etiqueta-carpeta">Carpeta de personajes</span>
        <output class="ruta" aria-labelledby="etiqueta-carpeta">{{ carpeta || ajustes.carpetaPorDefecto }}</output>
        <div class="fila">
          <button type="button" @click="elegir">Elegir carpeta</button>
          <button v-if="carpeta" type="button" class="texto" @click="carpeta = ''">Usar la predeterminada</button>
        </div>
        <small>Al cambiarla, los personajes ya guardados se quedan en la carpeta anterior.</small>
      </div>
      <div class="campo">
        <span id="etiqueta-blender">Blender</span>
        <output class="ruta" aria-labelledby="etiqueta-blender">{{ blender || 'Buscar automáticamente' }}</output>
        <div class="fila">
          <button type="button" @click="elegirBlender">Elegir blender.exe</button>
          <button v-if="blender" type="button" class="texto" @click="blender = ''">Buscar automáticamente</button>
        </div>
      </div>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <footer>
        <button type="button" @click="dialogo!.close()">Cancelar</button>
        <button class="principal">Guardar</button>
      </footer>
    </form>
  </dialog>
</template>

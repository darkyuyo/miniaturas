<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { OPCIONES_STL } from '../core/opciones.ts';
import type { OpcionesStl, Version } from '../core/blender.ts';
import type { EstadoCola } from '../core/cola.ts';
import type { InfoComfy } from '../core/comfy.ts';
import type { Personaje } from '../core/historial.ts';
import type { Modelo } from '../core/workflow.ts';
import type { Ajustes, EstadoStl, VersionVista } from '../preload/api.ts';
import { fallo, NOMBRE_MODELO, pedir, tiempo, urlDe } from './api.ts';
import icono from '../../recursos/icono.svg';
import DialogoAjustes from './componentes/DialogoAjustes.vue';
import PanelCola from './componentes/PanelCola.vue';
import PanelStl from './componentes/PanelStl.vue';
import Visor from './componentes/Visor.vue';

const cola = ref<EstadoCola>({ trabajos: [] });
const personajes = ref<Personaje[]>([]);
const elegido = ref<string>();
const modelo = ref<Modelo>('pixal3d');
const ajustes = ref<Ajustes>();
const verAjustes = ref(false);
const comfy = ref<InfoComfy>();
const probando = ref(false);
const arrastrando = ref(false);
const exportado = ref<string>();
const vistos = new Set<string>();
const versiones = ref<VersionVista[]>([]);
/** Versión que se ve; undefined es el modelo original. */
const nombreVersion = ref<string>();
const version = computed(() => versiones.value.find((v) => v.nombre === nombreVersion.value));
const opciones = ref<OpcionesStl>({ ...OPCIONES_STL });
const marcando = ref(false);
const trabajoStl = ref<EstadoStl>();

watch(elegido, async (carpeta) => {
  versiones.value = [];
  nombreVersion.value = undefined;
  marcando.value = false;
  opciones.value = { ...OPCIONES_STL };
  if (!carpeta) return;
  const lista = (await pedir('stl:versiones', carpeta)) ?? [];
  if (elegido.value !== carpeta) return;
  versiones.value = lista;
  // Se parte de lo último que se usó con este personaje.
  if (lista[0]) opciones.value = { ...lista[0].opciones };
});

async function alCrearStl(carpeta: string, v: Version) {
  const lista = (await pedir('stl:versiones', carpeta)) ?? [];
  if (elegido.value !== carpeta) return;
  versiones.value = lista;
  nombreVersion.value = v.nombre;
  exportado.value = undefined;
}

function marcar(cabeza: number) {
  opciones.value = { ...opciones.value, cabeza };
  marcando.value = false;
}

async function recargar() {
  personajes.value = (await pedir('personajes:listar')) ?? [];
  if (!personajes.value.some((p) => p.carpeta === elegido.value)) elegido.value = personajes.value[0]?.carpeta;
}

async function probarComfy() {
  if (probando.value) return;
  probando.value = true;
  const r = await window.api.pedir('comfy:probar');
  comfy.value = r.ok ? r.valor : undefined;
  probando.value = false;
}

async function recibirCola(e: EstadoCola) {
  cola.value = e;
  const nuevos = e.trabajos.filter((t) => t.carpeta && !vistos.has(t.id));
  if (!nuevos.length) return;
  for (const t of nuevos) vistos.add(t.id);
  await recargar();
  elegir(nuevos.at(-1)!.carpeta!);
}

function elegir(carpeta: string) {
  elegido.value = carpeta;
  exportado.value = undefined;
}

async function exportar() {
  exportado.value = undefined;
  exportado.value = await pedir('personajes:exportar', elegido.value!, nombreVersion.value);
}

function soltar(e: DragEvent) {
  arrastrando.value = false;
  const rutas = [...(e.dataTransfer?.files ?? [])].map((f) => window.api.rutaDeArchivo(f));
  if (rutas.length) void pedir('cola:agregar', rutas, modelo.value);
}

function alGuardar(a: Ajustes) {
  ajustes.value = a;
  modelo.value = a.config.modelo ?? 'pixal3d';
  void recargar();
  void probarComfy();
}

const fecha = (iso: string) => new Date(iso).toLocaleString('es', { dateStyle: 'medium', timeStyle: 'short' });

onMounted(async () => {
  window.api.alCambiarCola(recibirCola);
  window.api.alCambiarStl((e) => (trabajoStl.value = e));
  trabajoStl.value = await pedir('stl:estado');
  window.addEventListener('focus', probarComfy);
  void probarComfy();
  ajustes.value = await pedir('ajustes:leer');
  modelo.value = ajustes.value?.config.modelo ?? 'pixal3d';
  await recargar();
  const e = await pedir('cola:estado');
  if (e) await recibirCola(e);
});
</script>

<template>
  <div class="app" @dragover.prevent="arrastrando = true" @dragleave.self="arrastrando = false" @drop.prevent="soltar">
    <aside>
      <section class="nuevo">
        <h1><img :src="icono" alt="" />Miniaturas</h1>
        <fieldset class="selector">
          <legend>Modelo</legend>
          <label v-for="(nombre, id) in NOMBRE_MODELO" :key="id"><input v-model="modelo" type="radio" :value="id" />{{ nombre }}</label>
        </fieldset>
        <button class="principal" @click="pedir('cola:elegir', modelo)">Agregar imágenes</button>
        <small>También puedes arrastrarlas a la ventana.</small>
      </section>
      <div class="listas">
        <PanelCola :cola="cola" @ver="elegir" />
        <section aria-labelledby="titulo-historial">
          <header><h2 id="titulo-historial">Personajes</h2></header>
          <p v-if="!personajes.length" class="vacio">Aquí aparecerán los personajes que generes.</p>
          <ul>
            <li v-for="p in personajes" :key="p.carpeta">
              <button class="personaje" :aria-current="p.carpeta === elegido" @click="elegir(p.carpeta)">
                <img :src="urlDe(p.carpeta, 'imagen')" alt="" loading="lazy" />
                <span>
                  <span class="nombre">{{ p.carpeta }}</span>
                  <span class="menor">{{ fecha(p.creado) }}</span>
                  <span class="menor">{{ NOMBRE_MODELO[p.modelo] }} · {{ (p.bytes / 1e6).toFixed(0) }} MB · {{ tiempo(p.segundos) }}</span>
                </span>
              </button>
            </li>
          </ul>
        </section>
      </div>
      <footer class="estado">
        <button class="texto" :title="comfy ? `${comfy.gpu ?? ''} · puerto ${comfy.puerto}` : 'Volver a comprobar'" @click="probarComfy">
          <i :class="{ bien: comfy }" />
          {{ comfy ? `ComfyUI ${comfy.version}` : probando ? 'Buscando ComfyUI…' : 'ComfyUI cerrado' }}
        </button>
        <button class="texto" :disabled="!ajustes" @click="verAjustes = true">Ajustes</button>
      </footer>
    </aside>

    <main>
      <header v-if="elegido" class="barra">
        <h2>{{ elegido }}</h2>
        <label v-if="versiones.length" class="version">
          Ver
          <select v-model="nombreVersion">
            <option :value="undefined">Original</option>
            <option v-for="v in versiones" :key="v.nombre" :value="v.nombre">STL {{ v.nombre }} · {{ v.opciones.altura }} mm{{ v.cambio ? ' · con cambio' : '' }}</option>
          </select>
        </label>
        <button @click="pedir('personajes:abrir', elegido, nombreVersion)">Abrir carpeta</button>
        <button :class="{ principal: version }" @click="exportar">{{ version ? 'Exportar STL' : 'Exportar GLB' }}</button>
      </header>
      <div class="trabajo-3d">
        <Visor :carpeta="elegido" :version="nombreVersion" :inclinacion="opciones.inclinacion" :cabeza="opciones.cabeza" :altura="opciones.altura" :base="opciones.base" :marcando="marcando && !version" @marcar="marcar" />
        <PanelStl
          v-if="elegido"
          :key="elegido"
          v-model:opciones="opciones"
          v-model:marcando="marcando"
          :carpeta="elegido"
          :version="version"
          :trabajo="trabajoStl"
          @creado="alCrearStl(elegido, $event)"
          @original="nombreVersion = undefined"
        />
      </div>
      <div v-if="fallo" class="aviso error" role="alert">
        <div>
          <p>{{ fallo.mensaje }}</p>
          <details v-if="fallo.detalle">
            <summary>Detalle técnico</summary>
            <pre>{{ fallo.detalle }}</pre>
          </details>
        </div>
        <button class="texto" @click="fallo = undefined">Cerrar</button>
      </div>
      <div v-else-if="exportado" class="aviso" role="status">
        <p>Archivo exportado en {{ exportado }}</p>
        <button class="texto" @click="exportado = undefined">Cerrar</button>
      </div>
    </main>

    <div v-if="arrastrando" class="soltar">Suelta las imágenes para generarlas con {{ NOMBRE_MODELO[modelo] }}</div>
    <DialogoAjustes v-if="verAjustes && ajustes" :ajustes="ajustes" @cerrar="verAjustes = false" @guardado="alGuardar" />
  </div>
</template>

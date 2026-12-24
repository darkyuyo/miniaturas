<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import type { OpcionesStl, Version } from '../../core/blender.ts';
import type { EstadoStl, VersionVista } from '../../preload/api.ts';
import { pedir, tiempo } from '../api.ts';

const props = defineProps<{ carpeta: string; version: VersionVista | undefined; trabajo: EstadoStl | undefined }>();
const opciones = defineModel<OpcionesStl>('opciones', { required: true });
const marcando = defineModel<boolean>('marcando', { required: true });
const emit = defineEmits<{ creado: [v: Version]; original: [] }>();

const ahora = ref(Date.now());
const reloj = setInterval(() => (ahora.value = Date.now()), 1000);
onBeforeUnmount(() => clearInterval(reloj));

const conBase = computed({
  get: () => opciones.value.base > 0,
  set: (si) => cambiar({ base: si ? 25 : 0 }),
});
const mio = computed(() => props.trabajo?.carpeta === props.carpeta);
const num = (n: number, d = 1) => n.toLocaleString('es', { maximumFractionDigits: d });

function cambiar(c: Partial<OpcionesStl>) {
  opciones.value = { ...opciones.value, ...c };
}
function inclinar(e: Event) {
  // Al girar el modelo, la marca de la cabeza deja de valer.
  const { cabeza: _c, ...resto } = opciones.value;
  opciones.value = { ...resto, inclinacion: (e.target as HTMLInputElement).valueAsNumber };
}
function quitarMarca() {
  const { cabeza: _c, ...resto } = opciones.value;
  opciones.value = resto;
}
async function crear() {
  marcando.value = false;
  const v = await pedir('stl:crear', props.carpeta, { ...opciones.value });
  if (v) emit('creado', v);
}
</script>

<template>
  <section class="panel-stl" aria-labelledby="titulo-stl">
    <template v-if="version">
      <h2 id="titulo-stl">{{ version.nombre }}</h2>
      <p :class="version.imprimible ? 'bien' : 'error'">{{ version.imprimible ? 'Malla cerrada y sin defectos' : 'La malla tiene defectos' }}</p>
      <ul v-if="version.avisos.length" class="avisos">
        <li v-for="a in version.avisos" :key="a">{{ a }}</li>
      </ul>
      <dl>
        <dt>Tamaño total</dt>
        <dd>{{ version.informe.tamano.map((n) => num(n)).join(' × ') }} mm</dd>
        <dt>Volumen</dt>
        <dd>{{ num(version.informe.volumen / 1000, 2) }} ml</dd>
        <dt>Altura pedida</dt>
        <dd>{{ num(version.opciones.altura) }} mm{{ version.opciones.cabeza ? ', hasta la cabeza' : '' }}</dd>
        <dt>Base</dt>
        <dd>{{ version.opciones.base ? `${num(version.opciones.base)} mm` : 'Sin base' }}</dd>
        <dt>Grosor mínimo</dt>
        <dd>{{ num(version.opciones.grosorMinimo, 2) }} mm{{ version.opciones.estricto ? ', estricto' : '' }}</dd>
        <dt>Inclinación</dt>
        <dd>{{ version.opciones.inclinacion }}°</dd>
        <dt>Triángulos</dt>
        <dd>{{ num(version.informe.triangulos, 0) }}</dd>
      </dl>
      <button @click="$emit('original')">Cambiar y crear otra</button>
    </template>

    <form v-else @submit.prevent="crear">
      <h2 id="titulo-stl">Crear STL</h2>
      <fieldset :disabled="mio">
        <label>
          Altura (mm)
          <input type="number" min="10" max="150" step="any" required :value="opciones.altura" @input="cambiar({ altura: ($event.target as HTMLInputElement).valueAsNumber })" />
        </label>
        <div class="campo">
          <small v-if="opciones.cabeza">Se mide hasta la marca. Lo que quede por encima se suma.</small>
          <small v-else>Se mide hasta el punto más alto. Si levanta un arma, marca la cabeza para que el cuerpo no se achique.</small>
          <div class="fila">
            <button type="button" :aria-pressed="marcando" @click="marcando = !marcando">{{ marcando ? 'Haz clic en la cabeza…' : opciones.cabeza ? 'Marcar otra vez' : 'Marcar la cabeza' }}</button>
            <button v-if="opciones.cabeza" type="button" class="texto" @click="quitarMarca">Quitar</button>
          </div>
        </div>
        <label>
          Inclinación: {{ opciones.inclinacion }}°
          <input type="range" min="-45" max="45" step="1" :value="opciones.inclinacion" @input="inclinar" />
          <small>A la derecha, hacia delante. Busca que los pies queden planos.</small>
        </label>
        <div class="campo">
          <label class="casilla"><input v-model="conBase" type="checkbox" />Base redonda</label>
          <label v-if="conBase">
            Diámetro (mm)
            <input type="number" min="10" max="120" step="any" required :value="opciones.base" @change="cambiar({ base: ($event.target as HTMLInputElement).valueAsNumber || 25 })" />
          </label>
        </div>
        <label>
          Grosor mínimo (mm)
          <input type="number" min="0.3" max="2" step="any" required :value="opciones.grosorMinimo" @input="cambiar({ grosorMinimo: ($event.target as HTMLInputElement).valueAsNumber })" />
          <small>Más grueso resiste mejor; más fino conserva más detalle.</small>
        </label>
        <label class="casilla"><input type="checkbox" :checked="opciones.estricto" @change="cambiar({ estricto: ($event.target as HTMLInputElement).checked })" />Engrosar también los detalles pegados al cuerpo</label>
      </fieldset>
      <div v-if="mio && trabajo" class="campo" role="status">
        <div class="fila menor"><span>{{ trabajo.etapa }}</span><span class="reloj">{{ tiempo(Math.max(0, ahora - trabajo.inicio) / 1000) }}</span></div>
        <progress aria-label="Creando el STL" />
        <button type="button" @click="pedir('stl:cancelar')">Cancelar</button>
      </div>
      <button v-else class="principal" :disabled="!!trabajo">{{ trabajo ? 'Hay otro STL en curso' : 'Crear STL' }}</button>
    </form>
  </section>
</template>

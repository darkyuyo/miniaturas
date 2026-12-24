<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import type { OpcionesStl, Version } from '../../core/blender.ts';
import type { EstadoStl, PropuestaVista, VersionVista } from '../../preload/api.ts';
import { fallo, pedir, tiempo } from '../api.ts';
import DialogoCambio from './DialogoCambio.vue';

const props = defineProps<{ carpeta: string; version: VersionVista | undefined; trabajo: EstadoStl | undefined }>();
const opciones = defineModel<OpcionesStl>('opciones', { required: true });
const marcando = defineModel<boolean>('marcando', { required: true });
const emit = defineEmits<{ creado: [v: Version]; original: [] }>();

// Lo más fino que suele aguantar cada tipo de impresora.
const GROSORES = { Resina: 0.5, Filamento: 0.8 };

const ahora = ref(Date.now());
const reloj = setInterval(() => (ahora.value = Date.now()), 1000);
onBeforeUnmount(() => {
  clearInterval(reloj);
  if (pidiendo.value) void pedir('cambio:cancelar');
});

const texto = ref('');
const pidiendo = ref<number>();
const imposible = ref('');
const propuesta = ref<PropuestaVista>();
const fallido = ref<{ propuesta: PropuestaVista; error: string }>();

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
async function crear(p?: PropuestaVista) {
  marcando.value = false;
  fallido.value = undefined;
  const r = await window.api.pedir('stl:crear', props.carpeta, { ...opciones.value }, p?.id);
  if (r.ok) {
    if (r.valor) emit('creado', r.valor);
  } else if (p && r.error.codigo === 'SCRIPT_FALLO') fallido.value = { propuesta: p, error: r.error.detalle ?? '' };
  else fallo.value = r.error;
}

async function proponer(peticion: string, desde?: { version: string } | { propuesta: string; error: string }) {
  imposible.value = '';
  fallido.value = undefined;
  pidiendo.value = Date.now();
  const r = await pedir('cambio:proponer', props.carpeta, { ...opciones.value }, peticion, desde);
  pidiendo.value = undefined;
  if (!r) return;
  if ('imposible' in r) imposible.value = r.imposible;
  else propuesta.value = r;
}

async function reusar(version: string) {
  const p = await pedir('cambio:reusar', props.carpeta, version);
  if (!p) return;
  emit('original');
  propuesta.value = p;
}

function ejecutar() {
  const p = propuesta.value!;
  propuesta.value = undefined;
  void crear(p);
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
      <div v-if="version.cambio" class="campo">
        <strong>Cambio aplicado</strong>
        <p>{{ version.cambio.resumen }}</p>
        <button @click="reusar(version.nombre)">Ver el script y repetirlo</button>
      </div>
      <button @click="$emit('original')">Cambiar y crear otra</button>
    </template>

    <form v-else @submit.prevent="crear()">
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
        <div class="campo">
          Voy a imprimir en
          <div class="selector" role="group" aria-label="Tipo de impresora">
            <button v-for="(g, nombre) in GROSORES" :key="nombre" type="button" :aria-pressed="opciones.grosorMinimo === g" @click="cambiar({ grosorMinimo: g })">{{ nombre }}</button>
          </div>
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
    <div class="campo cambio-texto">
      <h2>{{ version?.cambio ? 'Seguir cambiándola' : 'Cambiar con texto' }}</h2>
      <textarea v-model="texto" rows="3" maxlength="2000" aria-label="Describe el cambio" placeholder="Por ejemplo: base de piedra agrietada" :disabled="!!pidiendo || mio" />
      <small>Envía tu texto y la imagen a Claude, con tu cuenta. Verás el script antes de ejecutarlo. No cambia la cara ni la pose.</small>
      <div v-if="pidiendo" class="campo" role="status">
        <div class="fila menor"><span>Claude está preparando el cambio</span><span class="reloj">{{ tiempo(Math.max(0, ahora - pidiendo) / 1000) }}</span></div>
        <progress aria-label="Esperando a Claude" />
        <button @click="pedir('cambio:cancelar')">Cancelar</button>
      </div>
      <button v-else :disabled="!texto.trim() || !!trabajo" @click="proponer(texto, version?.cambio && { version: version.nombre })">Pedir a Claude</button>
      <p v-if="imposible" class="avisos" role="status">{{ imposible }}</p>
      <div v-if="fallido" class="campo error" role="alert">
        <p>El cambio falló al ejecutarse. No se creó ninguna versión y el original sigue intacto.</p>
        <details><summary>Detalle técnico</summary><pre>{{ fallido.error }}</pre></details>
        <button @click="proponer(fallido.propuesta.peticion, { propuesta: fallido.propuesta.id, error: fallido.error })">Pedir a Claude que lo corrija</button>
      </div>
    </div>
    <DialogoCambio v-if="propuesta" :key="propuesta.id" :propuesta="propuesta" @cerrar="propuesta = undefined" @ejecutar="ejecutar" />
  </section>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { urlDe } from '../api.ts';

const props = defineProps<{ carpeta: string | undefined; version?: string | undefined; inclinacion: number; cabeza?: number | undefined; altura: number; base: number; marcando: boolean }>();
const emit = defineEmits<{ marcar: [fraccion: number] }>();
const marco = useTemplateRef('marco');
const conColor = ref(true);
const estado = ref<'vacio' | 'cargando' | 'listo' | 'error'>('vacio');
const porcentaje = ref(0);
const triangulos = ref(0);

let render: THREE.WebGLRenderer | undefined;
let controles: OrbitControls;
let modelo: THREE.Object3D | undefined;
let observador: ResizeObserver;
let carga: AbortController | undefined;
let pendiente = 0;
const escena = new THREE.Scene();
const camara = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
const arcilla = new THREE.MeshStandardMaterial({ color: 0xb9b4aa, roughness: 0.75, side: THREE.DoubleSide });
const marca = new THREE.Mesh(new THREE.CircleGeometry(1, 64).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xe0a458, transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthWrite: false }));
const disco = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 1, 96), new THREE.MeshStandardMaterial({ color: 0xb9b4aa, roughness: 0.75 }));
const originales = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();

// Solo se dibuja cuando algo cambia, para dejarle la GPU a ComfyUI.
function pintar() {
  pendiente ||= requestAnimationFrame(() => {
    pendiente = 0;
    if (controles.update()) pintar();
    render?.render(escena, camara);
  });
}

function soltarModelo() {
  if (!modelo) return;
  escena.remove(modelo);
  for (const [malla, material] of originales) {
    malla.geometry.dispose();
    for (const m of [material].flat()) {
      for (const v of Object.values(m)) {
        if (v instanceof THREE.Texture) {
          (v.source.data as ImageBitmap | undefined)?.close?.();
          v.dispose();
        }
      }
      m.dispose();
    }
  }
  originales.clear();
  modelo = undefined;
}

function vestir() {
  for (const [malla, material] of originales) malla.material = conColor.value ? material : arcilla;
  pintar();
}

/** Inclina el original como lo hará Blender y coloca la marca de la cabeza. */
function colocar() {
  if (!modelo) return;
  if (!props.version) modelo.rotation.x = THREE.MathUtils.degToRad(props.inclinacion);
  marca.visible = !props.version && props.cabeza !== undefined;
  if (marca.visible) {
    const caja = new THREE.Box3().setFromObject(modelo, true);
    const t = caja.getSize(new THREE.Vector3());
    caja.getCenter(marca.position);
    marca.position.y = caja.min.y + t.y * props.cabeza!;
    marca.scale.setScalar(Math.max(t.x, t.z) * 0.6);
  }
  colocarBase();
  pintar();
}

/** Muestra la base donde la pondrá Blender: centrada bajo lo que está más cerca del suelo. */
function colocarBase() {
  disco.visible = !!modelo && !props.version && props.base > 0 && props.altura > 0;
  if (!modelo || !disco.visible) return;
  modelo.updateWorldMatrix(true, true);
  const caja = new THREE.Box3().setFromObject(modelo, true);
  const mm = ((caja.max.y - caja.min.y) * (props.cabeza ?? 1)) / props.altura;
  const limite = caja.min.y + Math.max(1, props.altura * 0.04) * mm;
  const pies = new THREE.Box3();
  const p = new THREE.Vector3();
  for (const malla of originales.keys()) {
    const pos = malla.geometry.attributes.position!;
    for (let i = 0; i < pos.count; i++) {
      p.fromBufferAttribute(pos, i).applyMatrix4(malla.matrixWorld);
      if (p.y < limite) pies.expandByPoint(p);
    }
  }
  pies.getCenter(disco.position);
  disco.position.y = caja.min.y - 1.5 * mm;
  disco.scale.set(props.base * mm, 3 * mm, props.base * mm);
}

let inicioClic = { x: 0, y: 0 };
function alPulsar(e: PointerEvent) {
  inicioClic = { x: e.clientX, y: e.clientY };
}
function alClic(e: MouseEvent) {
  // Un arrastre gira la cámara: solo cuenta un clic quieto.
  if (!props.marcando || !modelo || !render || Math.hypot(e.clientX - inicioClic.x, e.clientY - inicioClic.y) > 4) return;
  const r = render.domElement.getBoundingClientRect();
  const rayo = new THREE.Raycaster();
  rayo.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2), camara);
  const punto = rayo.intersectObject(modelo, true)[0]?.point;
  if (!punto) return;
  const caja = new THREE.Box3().setFromObject(modelo, true);
  emit('marcar', Math.min(1, Math.max(0.2, (punto.y - caja.min.y) / (caja.max.y - caja.min.y))));
}

function encuadrar() {
  if (!modelo) return;
  const caja = new THREE.Box3().setFromObject(modelo);
  if (disco.visible) caja.expandByObject(disco);
  const { center, radius } = caja.getBoundingSphere(new THREE.Sphere());
  const vertical = THREE.MathUtils.degToRad(camara.fov / 2);
  const medio = Math.min(vertical, Math.atan(Math.tan(vertical) * camara.aspect));
  const distancia = radius / Math.sin(medio);
  camara.position.copy(center).add(new THREE.Vector3(0.35, 0.2, 1).normalize().multiplyScalar(distancia));
  camara.near = distancia / 100;
  camara.far = distancia * 20;
  camara.updateProjectionMatrix();
  controles.target.copy(center);
  controles.minDistance = radius * 0.2;
  controles.maxDistance = distancia * 4;
  pintar();
}

async function descargar(url: string, senal: AbortSignal): Promise<ArrayBuffer> {
  const r = await fetch(url, { signal: senal });
  if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
  const total = Number(r.headers.get('content-length')) || 0;
  let leido = 0;
  const conteo = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    transform(trozo, c) {
      leido += trozo.length;
      if (total) porcentaje.value = Math.round((leido / total) * 100);
      c.enqueue(trozo);
    },
  });
  return new Response(r.body.pipeThrough(conteo)).arrayBuffer();
}

async function abrir(carpeta: string, version: string | undefined, senal: AbortSignal): Promise<THREE.Object3D> {
  const datos = await descargar(version ? urlDe(carpeta, 'stl', version) : urlDe(carpeta, 'glb'), senal);
  if (!version) return (await new GLTFLoader().parseAsync(datos, '')).scene;
  const malla = new THREE.Mesh(new STLLoader().parse(datos), new THREE.MeshStandardMaterial({ color: 0xb9b4aa, roughness: 0.75 }));
  // El STL tiene la altura en Z.
  malla.rotation.x = -Math.PI / 2;
  return malla;
}

async function cargar(carpeta: string | undefined, version: string | undefined) {
  carga?.abort();
  const control = (carga = new AbortController());
  soltarModelo();
  marca.visible = disco.visible = false;
  pintar();
  if (!carpeta) return void (estado.value = 'vacio');
  estado.value = 'cargando';
  porcentaje.value = 0;
  try {
    const scene = await abrir(carpeta, version, control.signal);
    let n = 0;
    const mallas: THREE.Mesh[] = [];
    scene.traverse((o) => {
      if (o instanceof THREE.Mesh) mallas.push(o);
    });
    // Si mientras tanto se eligió otro personaje, este se descarta.
    const vigente = carga === control;
    if (vigente) soltarModelo();
    for (const m of mallas) {
      originales.set(m, m.material);
      n += (m.geometry.index?.count ?? m.geometry.attributes.position?.count ?? 0) / 3;
    }
    modelo = scene;
    if (!vigente) return soltarModelo();
    triangulos.value = n;
    escena.add(scene);
    vestir();
    colocar();
    encuadrar();
    estado.value = 'listo';
  } catch {
    if (carga === control) estado.value = 'error';
  }
}

onMounted(() => {
  const el = marco.value!;
  render = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  render.toneMapping = THREE.NeutralToneMapping;
  render.setPixelRatio(Math.min(devicePixelRatio, 2));
  el.append(render.domElement);
  const pmrem = new THREE.PMREMGenerator(render);
  escena.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  escena.environmentIntensity = 0.7;
  pmrem.dispose();
  const luz = new THREE.DirectionalLight(0xffffff, 1.8);
  // La luz acompaña a la cámara para que la espalda también se vea bien.
  luz.position.set(1, 1.5, 1);
  luz.target.position.set(0, 0, -1);
  camara.add(luz, luz.target);
  escena.add(camara, marca, disco);
  marca.visible = disco.visible = false;
  render.domElement.addEventListener('pointerdown', alPulsar);
  render.domElement.addEventListener('click', alClic);
  controles = new OrbitControls(camara, render.domElement);
  controles.enableDamping = true;
  controles.addEventListener('change', pintar);
  observador = new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = el;
    if (!w || !h) return;
    render!.setSize(w, h);
    camara.aspect = w / h;
    camara.updateProjectionMatrix();
    pintar();
  });
  observador.observe(el);
  watch([() => props.carpeta, () => props.version], ([c, v]) => cargar(c, v), { immediate: true });
  watch([() => props.inclinacion, () => props.cabeza, () => props.altura, () => props.base], colocar);
  watch(conColor, vestir);
});

onBeforeUnmount(() => {
  carga?.abort();
  carga = undefined;
  cancelAnimationFrame(pendiente);
  observador.disconnect();
  controles.dispose();
  soltarModelo();
  render?.dispose();
});
</script>

<template>
  <div class="visor" :class="{ marcando }">
    <div ref="marco" class="lienzo" />
    <div v-if="estado === 'vacio'" class="mensaje">
      <strong>Todavía no hay nada que ver</strong>
      <span>Elige un personaje guardado o agrega una imagen.</span>
    </div>
    <div v-else-if="estado === 'cargando'" class="mensaje" role="status">
      {{ porcentaje < 100 ? `Abriendo el modelo… ${porcentaje} %` : 'Preparando la vista…' }}
    </div>
    <div v-else-if="estado === 'error'" class="mensaje" role="alert">
      <strong>No pude abrir este modelo</strong>
      <span>El archivo puede haberse movido, borrado o dañado.</span>
      <button @click="cargar(carpeta, version)">Volver a intentar</button>
    </div>
    <template v-else>
      <div class="controles">
        <div v-if="!version" class="selector" role="group" aria-label="Aspecto del modelo">
          <button :aria-pressed="conColor" @click="conColor = true">Con color</button>
          <button :aria-pressed="!conColor" @click="conColor = false">Sin color</button>
        </div>
        <button @click="encuadrar">Centrar</button>
      </div>
      <p class="datos">{{ triangulos.toLocaleString('es') }} triángulos</p>
    </template>
  </div>
</template>
